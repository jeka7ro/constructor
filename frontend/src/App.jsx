import React, { useState, useEffect, Suspense, lazy } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { useAuthStore } from './store/authStore'
import { useAdminStore } from './store/adminStore'
import { usePartnerStore } from './store/partnerStore'
import { useTenantStore } from './store/tenantStore'
import api from './lib/api'
import { applyTenantTheme, enforceIconButtonsAccessibility } from './lib/tenantTheme'
import Login from './pages/Login'
import { Loader2 } from 'lucide-react'
import i18n from './i18n'

// Eager load core admin pages for INSTANT navigation and 0 delays (never unmount Sidebar/Header)
import AdminDashboard from './pages/admin/AdminDashboard'
import AlertsManagement from './pages/admin/AlertsManagement'
import AdminOverview from './pages/admin/AdminOverview'
import TimesheetApprovalPage from './pages/admin/TimesheetApprovalPage'
import ReportsPage from './pages/admin/ReportsPage'
import EmployeesManagement from './pages/admin/EmployeesManagement'
import LogisticsRouter from './pages/admin/logistics/LogisticsRouter'
import PricingAnalytics from './pages/admin/PricingAnalytics'
import SitesManagement from './pages/admin/SitesManagement'
import ActivitiesManagement from './pages/admin/ActivitiesManagement'
import QuotesManagement from './pages/admin/QuotesManagement'
import InvoicingManagement from './pages/admin/InvoicingManagement'
import InvoiceDetails from './pages/admin/InvoiceDetails'
import AdminChats from './pages/admin/AdminChats'
import IsoflexHistory from './pages/admin/IsoflexHistory'
import ClientAnalytics from './pages/admin/ClientAnalytics'
import ClientsManagement from './pages/admin/ClientsManagement'
import ClientDetail from './pages/admin/ClientDetail'
import LiveTracking from './pages/admin/LiveTracking'
import WarehouseManagement from './pages/admin/WarehouseManagement'
import FleetManagement from './pages/admin/FleetManagement'
import TransportManagement from './pages/admin/TransportManagement'
import AdminMaterialRequests from './pages/admin/AdminMaterialRequests'
import ExpensesManagement from './pages/admin/ExpensesManagement'
import UsersManagement from './pages/admin/UsersManagement'
import TeamsManagement from './pages/admin/TeamsManagement'
import PartnersManagement from './pages/admin/PartnersManagement'
import AccommodationsManagement from './pages/admin/AccommodationsManagement'
import PricingSettingsPage from './pages/admin/PricingSettingsPage'
import SettingsPage from './pages/admin/SettingsPage'
import PublicCalculator from './pages/PublicCalculator'
import AdminLogin from './pages/admin/AdminLogin'
import AuditLogs from './pages/admin/AuditLogs'
import PhotoTestPage from './pages/admin/PhotoTestPage'
import SitePhotosPage from './pages/admin/SitePhotosPage'
import NotificationsPage from './pages/admin/NotificationsPage'
import ComplaintsManagement from './pages/admin/ComplaintsManagement'
import LeavesManagement from './pages/admin/LeavesManagement'
import AdminEmergencies from './pages/admin/AdminEmergencies'
import EmailLogs from './pages/admin/EmailLogs'
import ProformaView from './pages/admin/ProformaView'
import DevisView from './pages/admin/DevisView'
import AdminBackups from './pages/admin/AdminBackups'
import OrganizationsManagement from './pages/admin/OrganizationsManagement'
import WorkOrders from './pages/admin/WorkOrders'
import WorkOrderForm from './pages/admin/WorkOrderForm'
import WorkOrderDetail from './pages/admin/WorkOrderDetail'
import WorkOrderCalculations from './pages/admin/WorkOrderCalculations'

// Lazy load secondary/public/employee pages
const Dashboard = lazy(() => import('./pages/Dashboard'))
const TodayTimesheet = lazy(() => import('./pages/TodayTimesheet'))
const History = lazy(() => import('./pages/History'))
const DemoSignup = lazy(() => import('./pages/DemoSignup'))
const WorkspaceRouter = lazy(() => import('./pages/WorkspaceRouter'))
const TimesheetsPage = lazy(() => import('./pages/employee/TimesheetsPage'))
const TimesheetForm = lazy(() => import('./pages/employee/TimesheetForm'))
const ClockInPage = lazy(() => import('./pages/employee/ClockInPage'))
const PublicProformaView = lazy(() => import('./pages/PublicProformaView'))
const DevisOnline = lazy(() => import('./pages/DevisOnline'))
const PartnerPlanning = lazy(() => import('./pages/partner/PartnerPlanning'))
const PartnerLogin = lazy(() => import('./pages/partner/PartnerLogin'))
const PartnerDashboard = lazy(() => import('./pages/partner/PartnerDashboard'))
const PartnerOrderDetail = lazy(() => import('./pages/partner/PartnerOrderDetail'))
const EmployeeComplaints = lazy(() => import('./pages/employee/EmployeeComplaints'))
const EmployeeMaterialRequests = lazy(() => import('./pages/employee/EmployeeMaterialRequests'))
const TermsPage = lazy(() => import('./pages/public/legal/TermsPage'))
const PrivacyPage = lazy(() => import('./pages/public/legal/PrivacyPage'))
const DpaPage = lazy(() => import('./pages/public/legal/DpaPage'))
const EmployeeEmergencies = lazy(() => import('./pages/employee/EmployeeEmergencies'))
const EmployeeInventory = lazy(() => import('./pages/employee/EmployeeInventory'))
const WorkerOrdersPage = lazy(() => import('./pages/employee/WorkerOrdersPage'))
const EmployeeFleetMap = lazy(() => import('./pages/employee/EmployeeFleetMap'))
const WorkOrderConfirm = lazy(() => import('./pages/public/WorkOrderConfirm'))
const PublicLiveTrack = lazy(() => import('./pages/public/PublicLiveTrack'))
const ShortRedirect = lazy(() => import('./pages/public/ShortRedirect'))
const QuoteCalculator = lazy(() => import('./pages/public/QuoteCalculator'))
const PricingTestSuite50 = lazy(() => import('./pages/admin/PricingTestSuite50'))
const AdminAssistant = lazy(() => import('./pages/admin/AdminAssistant'))
import EmployeeLayout from './components/layout/EmployeeLayout'
import { DialogOverlay } from './components/ui/DialogOverlay'
import { ToastOverlay } from './components/ui/ToastOverlay'
import CookieBanner from './components/common/CookieBanner'

// Loading fallback for lazy-loaded pages
function PageLoader() {
    return (
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100">
            <div className="text-center">
                <Loader2 className="w-10 h-10 animate-spin text-blue-600 mx-auto mb-3" />
                <p className="text-sm text-slate-600 font-medium">Chargement...</p>
            </div>
        </div>
    )
}

function isTransientChunkError(error) {
    if (!error) return false
    const msg = (error.message || '').toLowerCase()
    return (
        error.name === 'ChunkLoadError' ||
        msg.includes('fetch dynamically imported module') ||
        msg.includes('error loading dynamically imported module') ||
        msg.includes('mime type') ||
        msg.includes('importing a module script failed')
    )
}

class GlobalErrorBoundary extends React.Component {
    constructor(props) {
        super(props)
        this.state = { hasError: false, error: null }
    }
    static getDerivedStateFromError(error) {
        return { hasError: true, error }
    }
    componentDidCatch(error, errorInfo) {
        console.error('App routing error:', error)
        if (isTransientChunkError(error)) {
            window.location.reload()
        }
    }
    render() {
        if (this.state.hasError) {
            if (isTransientChunkError(this.state.error)) {
                return null
            }
            return (
                <div className="min-h-screen flex flex-col items-center justify-center bg-[#F2F4F8] dark:bg-slate-950 p-4">
                    <div className="w-full max-w-[380px] rounded-[24px] bg-[#F2F4F8] dark:bg-slate-900 text-slate-900 dark:text-white backdrop-blur-3xl saturate-150 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.34)] p-3.5 text-center">
                        <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 shadow-[0_1px_2px_rgba(15,23,42,0.05)] p-5">
                            <h2 className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-white">Une erreur de navigation est survenue</h2>
                            <p className="text-[13.5px] text-slate-500 dark:text-slate-400 mt-1.5">Veuillez réessayer ou actualiser la page pour continuer.</p>
                            {this.state.error && (
                                <div className="mt-3 p-3 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200/80 dark:border-rose-800/50 rounded-[12px] max-h-36 overflow-auto text-[11px] text-left tabular-nums">
                                    {this.state.error.message}
                                </div>
                            )}
                        </div>
                        <div className="flex gap-2 mt-3">
                            <button onClick={() => this.setState({ hasError: false, error: null })} className="flex-1 h-10 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 font-semibold text-[13.5px] rounded-[14px] transition-all cursor-pointer">
                                Réessayer
                            </button>
                            <button onClick={() => window.location.reload()} className="flex-1 h-10 bg-sky-600 hover:bg-sky-700 text-white font-semibold text-[13.5px] rounded-[14px] shadow-sm shadow-sky-600/20 transition-all cursor-pointer">
                                Actualiser la page
                            </button>
                        </div>
                    </div>
                </div>
            )
        }
        return this.props.children
    }
}

function App() {
    const { user } = useAuthStore()
    
    // Tenant Config Logic
    const setTenant = useTenantStore((state) => state.setTenant)
    const clearTenant = useTenantStore((state) => state.clearTenant)
    const getCurrentSubdomain = useTenantStore((state) => state.getCurrentSubdomain)
    const [invalidTenant, setInvalidTenant] = useState(false)

    useEffect(() => {
        const fetchTenantConfig = async () => {
            const subdomain = getCurrentSubdomain()
            if (!subdomain) {
                clearTenant()
                return
            }
            if (subdomain) {
                try {
                    const res = await api.get('/public/tenant-config', { params: { slug: subdomain } })
                    setTenant(res.data)
                    const isAssistantRoute = window.location.pathname.startsWith('/admin/assistant')
                    if (res.data.name && !isAssistantRoute) {
                        document.title = res.data.name;
                    }
                    const isAdminRoute = window.location.pathname.startsWith('/admin')
                    if (!isAdminRoute && res.data.default_language && !localStorage.getItem('user_ui_language')) {
                        i18n.changeLanguage(res.data.default_language)
                    }
                    
                    let iconUrl = res.data.favicon_url || res.data.logo_url;
                    if (!iconUrl && res.data.name) {
                        const initial = res.data.name.charAt(0).toUpperCase();
                        iconUrl = `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="20" fill="%232563eb"/><text x="50" y="70" font-size="60" fill="white" font-weight="bold" font-family="Arial" text-anchor="middle">${initial}</text></svg>`;
                    }
                    
                    if (iconUrl && !isAssistantRoute) {
                        // Update standard icon
                        let link = document.querySelector("link[rel='icon']");
                        if (!link) {
                            link = document.createElement('link');
                            link.rel = 'icon';
                            document.head.appendChild(link);
                        }
                        link.type = iconUrl.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
                        link.href = iconUrl;
                        
                        // Update apple-touch-icon for iOS/Chrome shortcuts
                        let appleLink = document.querySelector("link[rel='apple-touch-icon']");
                        if (!appleLink) {
                            appleLink = document.createElement('link');
                            appleLink.rel = 'apple-touch-icon';
                            document.head.appendChild(appleLink);
                        }
                        appleLink.href = iconUrl;
                    }

                    if (res.data.primary_color) {
                        let metaTheme = document.querySelector("meta[name='theme-color']");
                        if (!metaTheme) {
                            metaTheme = document.createElement('meta');
                            metaTheme.name = 'theme-color';
                            document.head.appendChild(metaTheme);
                        }
                        metaTheme.content = res.data.primary_color;
                    }
                } catch (err) {
                    console.error('Failed to load tenant config', err)
                    if (err.response && err.response.status === 404) {
                        setInvalidTenant(true)
                    }
                }
            }
        }
        
        fetchTenantConfig()
    }, [])

    // Apply tenant styles synchronously when tenant state is available (from persist or fetch)
    const tenantObj = useTenantStore((state) => state.tenant)
    useEffect(() => {
        const primaryHex = tenantObj?.primary_color || '#007EA7'
        applyTenantTheme(primaryHex, tenantObj?.secondary_color)

        let style = document.getElementById('tenant-dynamic-styles')
        if (!style) {
            style = document.createElement('style')
            style.id = 'tenant-dynamic-styles'
            document.head.appendChild(style)
        }
        style.innerHTML = `
            .bg-blue-600, .bg-indigo-600 {
                background-color: var(--tenant-accent) !important;
                color: var(--tenant-accent-fg) !important;
            }
            .text-blue-600, .text-indigo-600 { color: var(--tenant-accent-on-light, var(--tenant-accent)) !important; }
            .dark .text-blue-600, .dark .text-indigo-600 { color: var(--tenant-accent-text, var(--tenant-accent)) !important; }
            .border-blue-600, .border-indigo-600 { border-color: var(--tenant-accent) !important; }
            .ring-blue-600, .ring-indigo-600 { --tw-ring-color: var(--tenant-accent) !important; }
            .focus\\:border-blue-500:focus, .focus\\:border-indigo-500:focus { border-color: var(--tenant-accent) !important; }
            .hover\\:bg-blue-700:hover, .hover\\:bg-indigo-700:hover {
                background-color: var(--tenant-accent-hover) !important;
                color: var(--tenant-accent-fg) !important;
            }
            .hover\\:text-blue-700:hover, .hover\\:text-indigo-700:hover { color: var(--tenant-accent-hover) !important; }
        `
    }, [tenantObj?.primary_color, tenantObj?.secondary_color])

    // Enforce icon-only button accessibility (type="button" + aria-label) across dynamic renders
    useEffect(() => {
        enforceIconButtonsAccessibility(document)
        const observer = new MutationObserver(() => {
            enforceIconButtonsAccessibility(document)
        })
        observer.observe(document.body, { childList: true, subtree: true })
        return () => observer.disconnect()
    }, [])

    // ─── Auto-reload la deploy nou (fara refresh manual de la angajati) ───────
    useEffect(() => {
        let knownVersion = null

        const checkVersion = async () => {
            // Nu verifica daca ecranul e stins — economie baterie
            if (document.visibilityState !== 'visible') return
            try {
                const res = await fetch('/api/version')
                const data = await res.json()
                if (!knownVersion) {
                    knownVersion = data.version // Prima incarcare — stocheaza versiunea
                } else if (data.version !== knownVersion) {
                    // Versiune noua detectata — reload automat dupa 2s
                    setTimeout(() => window.location.reload(), 2000)
                }
            } catch (e) { /* offline sau eroare — ignoram */ }
        }

        checkVersion()
        // Verifica din 5 in 5 minute — 1 request mic, impact baterie: zero
        const interval = setInterval(checkVersion, 5 * 60 * 1000)
        return () => clearInterval(interval)
    }, [])

    if (invalidTenant) {
        return (
            <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 p-4">
                <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full text-center border border-slate-100">
                    <div className="w-20 h-20 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-6">
                        <svg className="w-10 h-10 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                        </svg>
                    </div>
                    <h1 className="text-2xl font-bold text-slate-800 mb-3">L'entreprise n'existe pas / Bedrijf bestaat niet</h1>
                    <p className="text-slate-600 mb-6">Le lien que vous avez visité n'est pas valide ou l'entreprise a été supprimée du système. / De link die u hebt bezocht is ongeldig of het bedrijf is uit het systeem verwijderd.</p>
                    <a href="http://localhost:5678" className="inline-block px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl transition-colors shadow-md shadow-blue-500/20">
                        Retour à la page d'accueil / Terug naar startpagina
                    </a>
                </div>
            </div>
        )
    }

    return (
        <GlobalErrorBoundary>
            <Router>
            <DialogOverlay />
            <ToastOverlay />
            <CookieBanner />
            <Suspense fallback={<PageLoader />}>
                <Routes>
                    {/* Admin Routes - MUST BE FIRST to prevent employee wildcard from catching them */}
                    <Route path="/admin/login" element={<AdminLogin />} />
                    <Route path="/admin" element={<AdminProtectedRoute><AdminDashboard /></AdminProtectedRoute>}>
                        <Route index element={<Navigate to="/admin/planning" replace />} />
                        <Route path="planning" element={<AdminOverview />} />
                        <Route path="quotes" element={<QuotesManagement />} />
                        <Route path="emails" element={<EmailLogs />} />
                        <Route path="users" element={<UsersManagement />} />
                        <Route path="audit-logs" element={<AuditLogs />} />
                        <Route path="employees" element={<EmployeesManagement />} />
                        <Route path="employees/:id" element={<EmployeesManagement />} />
                        <Route path="leaves" element={<LeavesManagement />} />
                        <Route path="organizations" element={<OrganizationsManagement />} />

                        <Route path="clients" element={<ClientsManagement />} />
                        <Route path="client-analytics" element={<ClientAnalytics />} />
                        <Route path="clients/:id" element={<ClientDetail />} />
                        <Route path="backups" element={<AdminBackups />} />
                        <Route path="sites" element={<SitesManagement />} />
                        <Route path="photos-test" element={<PhotoTestPage />} />
                        <Route path="reports" element={<ReportsPage />} />
                        <Route path="timesheets" element={<TimesheetApprovalPage />} />
                        <Route path="screed-analytics" element={<WorkOrderCalculations />} />
                        <Route path="pricing-analytics" element={<PricingAnalytics />} />
                        <Route path="test-calcul-50" element={<PricingTestSuite50 />} />
                            <Route path="activities" element={<ActivitiesManagement />} />
                            <Route path="settings" element={<SettingsPage />} />
                            <Route path="pricing-settings" element={<PricingSettingsPage />} />
                            <Route path="site-photos" element={<SitePhotosPage />} />
                            <Route path="invoicing" element={<InvoicingManagement />} />
                            <Route path="invoices/:id" element={<InvoiceDetails />} />
                            <Route path="teams" element={<TeamsManagement />} />
                        <Route path="fleet" element={<FleetManagement />} />
                        <Route path="transport" element={<TransportManagement />} />
                        <Route path="tracking" element={<LiveTracking />} />
                        <Route path="warehouse" element={<WarehouseManagement />} />
                        <Route path="complaints" element={<ComplaintsManagement />} />
                        <Route path="accommodations" element={<AccommodationsManagement />} />
                                <Route path="expenses" element={<ExpensesManagement />} />
                                <Route path="material-requests" element={<AdminMaterialRequests />} />
                                <Route path="emergencies" element={<AdminEmergencies />} />
                                <Route path="alerts" element={<AlertsManagement />} />
                        <Route path="notifications" element={<NotificationsPage />} />
                        <Route path="work-orders" element={<WorkOrders />} />
                        <Route path="chats" element={<AdminChats />} />
                        <Route path="assistant" element={<AdminAssistant />} />
                        <Route path="isoflex-history" element={<IsoflexHistory />} />
                        <Route path="work-orders/new" element={<WorkOrderForm />} />
                        <Route path="work-orders/:id" element={<WorkOrderDetail />} />
                        <Route path="work-orders/:id/edit" element={<WorkOrderForm />} />
                        <Route path="logistica/*" element={<LogisticsRouter />} />
                        <Route path="partners" element={<PartnersManagement />} />
                    </Route>

                    {/* Public Order Routes */}
                    <Route path="/confirm/:token" element={<WorkOrderConfirm />} />
                    <Route path="/track/:token" element={<PublicLiveTrack />} />
                    <Route path="/g/:code" element={<ShortRedirect kind="g" />} />
                    <Route path="/w/:code" element={<ShortRedirect kind="w" />} />
                    <Route path="/m/:code" element={<ShortRedirect kind="m" />} />
                    <Route path="/t/:code" element={<ShortRedirect kind="t" />} />
                    <Route path="/c/:code" element={<ShortRedirect kind="c" />} />
                    <Route path="/public/quotes/:token/pdf" element={<DevisView />} />
                    <Route path="/calculator" element={<PublicCalculator />} />

                    {/* Partner Routes */}
                    <Route path="/partner/login" element={
                        <PublicPartnerRoute>
                            <PartnerLogin />
                        </PublicPartnerRoute>
                    } />
                    
                    <Route path="/partner" element={
                        <ProtectedPartnerRoute>
                            <PartnerDashboard />
                        </ProtectedPartnerRoute>
                    }>
                        <Route path="planning" element={<PartnerPlanning />} />
                        <Route path="work-orders/:id" element={<PartnerOrderDetail />} />
                    </Route>

                    {/* Public Routes */}
                    <Route path="/login" element={
                        <PublicWorkerRoute>
                            <Login />
                        </PublicWorkerRoute>
                    } />

                    {/* Employee Routes */}
                    {user ? (
                        <Route element={<EmployeeLayout />}>
                            <Route path="/" element={<HomeRouter />} />
                            <Route path="/today" element={<TodayTimesheet />} />
                            <Route path="/history" element={<History />} />
                            <Route path="/clock-in" element={<ClockInPage />} />
                            <Route path="/timesheets" element={<TimesheetsPage />} />
                            <Route path="/timesheets/new" element={<TimesheetForm />} />
                            <Route path="/timesheets/:id" element={<TimesheetForm />} />
                            <Route path="/sesizari" element={<EmployeeComplaints />} />
                            <Route path="/material-requests" element={<EmployeeMaterialRequests />} />
                            <Route path="/my-inventory" element={<EmployeeInventory />} />
                            <Route path="/emergencies" element={<EmployeeEmergencies />} />
                            <Route path="/comenzi" element={<WorkerOrdersPage />} />
                            <Route path="/istoric" element={<WorkerOrdersPage isHistory={true} />} />
                            <Route path="/harta" element={<EmployeeFleetMap />} />
                        </Route>
                    ) : null}

                    <Route 
                        path="/admin/quotes/:id/pdf" 
                        element={
                            <Suspense fallback={<PageLoader />}>
                                <DevisView />
                            </Suspense>
                        } 
                    />

                    {/* Print-only routes */}
                    <Route 
                        path="/proforma/:id" 
                        element={
                            <Suspense fallback={<PageLoader />}>
                                <ProformaView />
                            </Suspense>
                        } 
                    />
                    
                    {/* Public route */}
                    <Route 
                        path="/public/proforma/:token" 
                        element={
                            <Suspense fallback={<PageLoader />}>
                                <PublicProformaView />
                            </Suspense>
                        } 
                    />
                    
                    {/* Ruta pentru varianta publică a calculatorului */}
                    <Route 
                        path="/devisonline" 
                        element={
                            <Suspense fallback={<PageLoader />}>
                                <DevisOnline />
                            </Suspense>
                        } 
                    />

                    {/* Legal Routes */}
                    <Route path="/termes-et-conditions" element={<Suspense fallback={<PageLoader />}><TermsPage /></Suspense>} />
                    <Route path="/politique-de-confidentialite" element={<Suspense fallback={<PageLoader />}><PrivacyPage /></Suspense>} />
                    <Route path="/dpa" element={<Suspense fallback={<PageLoader />}><DpaPage /></Suspense>} />

                    {/* Fallback - redirect based on path */}
                    <Route path="*" element={<SmartRedirect />} />
                </Routes>
            </Suspense>
        </Router>
        </GlobalErrorBoundary>
    )
}

// Smart redirect based on current path
function SmartRedirect() {
    const location = window.location.pathname
    const subdomain = useTenantStore.getState().getCurrentSubdomain()
    const { user } = useAuthStore.getState()
    const { admin } = useAdminStore.getState()

    // If user has a worker token and goes to root, prioritize worker interface
    if (user && location === '/') {
        return <WorkspaceRouter isAdmin={false} />
    }

    // If an admin tries to access a non-admin path (like root /), don't force them into admin
    // This allows testing the worker flow locally without incognito
    if (admin && location.startsWith('/admin')) {
        return <Navigate to="/admin/planning" replace />
    }
    
    // If no subdomain, we are on root, redirect to workspace router
    if (!subdomain) {
        if (location === '/demo') {
            return <DemoSignup />
        }
        return <WorkspaceRouter isAdmin={location.startsWith('/admin')} />
    }

    // If trying to access admin routes, redirect to admin login
    if (location.startsWith('/admin')) {
        return <Navigate to="/admin/login" replace />
    }

    // If it's exactly the root path, redirect to employee login
    if (location === '/') {
        return <Navigate to="/login" replace />
    }


    // Auto-correct /work-orders/:id if someone clicks an old notification link
    if (location.startsWith('/work-orders/')) {
        const qs = window.location.search || '';
        const idOrToken = location.replace('/work-orders/', '');
        if (admin) {
            return <Navigate to={`/admin/work-orders/${idOrToken}${qs}`} replace />
        }
        return <Navigate to={`/confirm/${idOrToken}${qs}`} replace />
    }

    // Auto-correct the wrong link I provided to Jordi
    if (location.startsWith('/public/calculator')) {
        const qs = window.location.search || '';
        return <Navigate to={`/calculator${qs}`} replace />
    }

    // Otherwise, show a generic 404 to avoid leaking employee interfaces
    return (
        <div className="min-h-screen flex flex-col items-center justify-center bg-[#F2F4F8] dark:bg-slate-950 p-6 text-center font-sans">
            <div className="w-full max-w-[360px] rounded-[24px] bg-[#F2F4F8] dark:bg-slate-900 backdrop-blur-3xl border-[1.5px] border-slate-300/95 dark:border-slate-700/85 ring-1 ring-slate-900/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.28)] p-3.5">
                <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 p-6">
                    <div className="text-4xl font-bold tracking-tight text-slate-400 dark:text-slate-500 mb-2 tabular-nums">404</div>
                    <p className="text-[17px] text-slate-900 dark:text-white font-bold tracking-tight">Lien introuvable ou expiré</p>
                    <p className="text-[13.5px] text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">Veuillez vérifier l'adresse web que vous avez saisie ou contactez-nous si vous pensez qu'il s'agit d'une erreur.</p>
                </div>
            </div>
        </div>
    )
}

function HomeRouter() {
    const tenant = useTenantStore((state) => state.tenant)
    const hasLongTerm = tenant?.has_long_term_sites !== false
    
    if (!hasLongTerm) {
        return <WorkerOrdersPage />
    }
    return <ClockInPage />
}

// Protected route for admin users
function AdminProtectedRoute({ children }) {
    const admin = useAdminStore((state) => state.admin)
    const [hydrated, setHydrated] = useState(false)

    useEffect(() => {
        // Wait for zustand persist to hydrate from localStorage
        const unsub = useAdminStore.persist.onFinishHydration(() => {
            setHydrated(true)
        })
        // If already hydrated (e.g. on subsequent renders)
        if (useAdminStore.persist.hasHydrated()) {
            setHydrated(true)
        }
        return () => unsub?.()
    }, [])

    // Show nothing while hydrating — prevents flash redirect
    if (!hydrated) {
        return null
    }

    if (!admin) {
        return <Navigate to="/admin/login" replace />
    }

    return children
}

function PublicWorkerRoute({ children }) {
    const { user } = useAuthStore()
    if (user) {
        return <Navigate to="/" replace />
    }
    return children
}

function PublicAdminRoute({ children }) {
    const { admin } = useAdminStore()
    if (admin) {
        return <Navigate to="/admin/planning" replace />
    }
    return children
}

function PublicPartnerRoute({ children }) {
    const { partner } = usePartnerStore()
    if (partner) {
        return <Navigate to="/partner/planning" replace />
    }
    return children
}

function ProtectedPartnerRoute({ children }) {
    const { partner } = usePartnerStore()
    if (!partner) {
        return <Navigate to="/partner/login" replace />
    }
    return children
}

export default App
