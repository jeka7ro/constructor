import React, { useState, useEffect } from 'react'
import { useParams, useLocation, useNavigate } from 'react-router-dom'
import { getPrice, buildQuoteItems } from '../../utils/pricingEngine';
import { Loader2, Printer } from 'lucide-react'
import api from '../../lib/api'
import { useTenantStore } from '../../store/tenantStore'
import { useTranslation } from 'react-i18next'
import i18nGlobal from '../../i18n'

export default function ProformaView({ workOrderData = null, config = null, workOrderId = null }) {
    const { t, i18n } = useTranslation()
    const urlParams = useParams()
    const id = workOrderId || urlParams.id
    const location = useLocation()
    const navigate = useNavigate()
    const { tenant } = useTenantStore()
    const searchParams = new URLSearchParams(location.search)
    const typeParam = searchParams.get('type')
    
    const [wo, setWo] = useState(workOrderData)
    const [loading, setLoading] = useState(!workOrderData)
    const [viewMode, setViewMode] = useState(typeParam || 'proforma')
    const [pricingSettings, setPricingSettings] = useState(null)

    useEffect(() => {
        if (wo && !typeParam) {
            setViewMode(wo.is_invoiced ? 'invoice' : 'proforma')
        }
    }, [wo, typeParam])

    const isInvoiceView = viewMode === 'invoice'
    
    // Switch language based on config if provided
    useEffect(() => {
        if (config?.lang && i18n.language !== config.lang) {
            i18n.changeLanguage(config.lang)
        }
    }, [config?.lang, i18n])
    
    // Translation helper specifically for Proforma (bypass hook state with global)
    const tL = (key) => {
        const tFunc = config?.lang ? i18nGlobal.getFixedT(config.lang) : t;
        return tFunc(`proforma.${key}`, {
            defaultValue: {
                'proforma': 'FACTURE PROFORMA',
                'date': 'Date :',
                'due': 'Échéance :',
                'to': 'À l\'attention de',
                'address': 'Chantier / Adresse',
                'desc': 'Description Services / Matériaux',
                'qty': 'Quantité',
                'price': 'Prix Unitaire',
                'total': 'Total Net',
                'subtotal': 'Sous-total',
                'base': 'Base de calcul',
                'vat': 'TVA',
                'grand_total': 'TOTAL À PAYER',
                'supplier': 'FOURNISSEUR',
                'client_none': 'Sans Client',
                'invoice_title': 'FACTURE',
                'note': 'Ceci est une facture proforma. Les produits et services seront fournis après confirmation du paiement ou selon le contrat en vigueur.',
                'total_label': 'Total :',
                'quote_comment_1': 'Le devis total exclut la TVA :',
                'quote_comment_2': 'pour les nouvelles constructions TVA 21%',
                'quote_comment_3': 'pour les renouvellements TVA 6%',
                'quote_comment_4': 'pour les entreprises disposant de numéros de TVA, autoliquidation et TVA non appliquée'
            }[key] || key
        })
    }

    useEffect(() => {
        let isMounted = true;
        
        const loadAll = async () => {
            try {
                let currentWo = workOrderData;
                
                // 1. Fetch WO if not provided
                if (!currentWo && id) {
                    const woRes = await api.get(`/admin/work-orders/${id}`);
                    currentWo = woRes.data;
                }
                
                if (!currentWo) {
                    if (isMounted) setLoading(false);
                    return;
                }
                
                // 2. Fetch Pricing Settings (using client_id for preferential tariffs)
                let psData = currentWo.pricingSettings || null;
                if (!psData) {
                    const allowPref = !currentWo?.prices?.disable_preferential_pricing;
                    const pricingQuery = (allowPref && currentWo.client_id) ? `?client_id=${currentWo.client_id}` : '';
                    const pricingRes = await api.get(`/admin/pricing-settings${pricingQuery}`).catch(err => {
                        console.error('Failed to load pricing settings:', err);
                        return { data: null };
                    });
                    psData = pricingRes.data;
                }
                
                if (isMounted) {
                    setWo(currentWo);
                    if (psData) {
                        setPricingSettings(psData);
                    }
                    setLoading(false);
                }
            } catch (err) {
                console.error(err);
                if (isMounted) setLoading(false);
            }
        };
        
        loadAll();
        
        return () => { isMounted = false; };
    }, [id, workOrderData]);

    const pData = config || wo?.proforma_data || null
    
    // Make sure we update i18n when pData.lang changes
    useEffect(() => {
        if (pData?.lang && pData.lang !== i18n.language) {
            i18n.changeLanguage(pData.lang);
        }
    }, [pData?.lang, i18n]);

    useEffect(() => {
        if (!loading && window.location.hash === '#bottom') {
            setTimeout(() => {
                window.scrollTo({ top: document.body.scrollHeight, behavior: 'auto' });
            }, 500);
        }
    }, [loading]);

    if (loading) return <div className="flex h-full items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-blue-600" /></div>
    if (!wo) return <div className="flex h-full items-center justify-center font-bold text-red-600">{t('common.not_found', 'Commande introuvable.')}</div>

    // Fiscal logic
    const isBelgium = tenant?.country === 'BE'
    const primaryColor = tenant?.primary_color || '#0a9ccd'
    
    // Apply config or defaults from DB
    const useVat = pData?.useVat ?? wo?.prices?.useVat ?? true
    let defaultVatRate = isBelgium ? 21 : 19;
    
    // Auto-calcul TVA bazat pe status client / lucrare din wo.prices
    const clientType = wo.client_type || 'fizica';
    const workType = wo.work_type || 'new';
    if (wo?.prices?.vat_type !== undefined) {
        defaultVatRate = parseFloat(wo.prices.vat_type);
    } else if (clientType === 'juridica') {
        defaultVatRate = parseFloat(wo.prices?.vat_legal_entity ?? 0);
    } else {
        if (workType === 'repair') {
            defaultVatRate = parseFloat(wo.prices?.vat_physical_repair ?? 6);
        } else {
            defaultVatRate = parseFloat(wo.prices?.vat_physical_new ?? 21);
        }
    }
    
    const vatRate = useVat ? (pData?.vatRate !== undefined ? parseFloat(pData.vatRate) : defaultVatRate) : 0
    const discountPct = pData?.discountPct || 0
    
    // Custom Client Fields
    const cName = pData?.clientName !== undefined ? pData.clientName : wo.client_name
    let cDetails = pData?.clientDetails !== undefined ? pData.clientDetails : wo.client_email

    // Retroactively patch old invoices that only saved the email in clientDetails
    if (!cDetails || cDetails === wo.client_email) {
        const parts = [];
        if (wo.client_email) parts.push(wo.client_email);
        
        const cui = wo.client_cui || wo.client_company_vat || wo.client?.cui || wo.client?.company_vat;
        if (cui) parts.push(`N° TVA: ${cui}`);
        
        const reg = wo.client_reg_com || wo.client?.reg_com || wo.client?.company_reg_number;
        if (reg) parts.push(`Reg: ${reg}`);
        
        const addr = wo.client_address || wo.client?.address || wo.client?.company_address || wo.site_address;
        if (addr) parts.push(addr);
        
        cDetails = parts.join('\n');
    }

    // ── MOTOR UNIC DE CALCUL ──────────────────────────────────────────────────
    // Dacă devizul are manual_override, folosim itemii salvați direct
    // Altfel recalculăm din Tarife (pricingSettings) prin buildQuoteItems()
    const isManualOverride = pData?.manual_override === true;
    const hasRealInvoiceData = isInvoiceView && (
        parseFloat(wo?.actual_surface_m2 || 0) > 0 ||
        parseFloat(wo?.actual_thickness_cm || 0) > 0 ||
        Object.keys(wo?.prices?.invoice || {}).length > 0
    );
    
    let items, subtotal, discountAmount, activeDiscountPct, vatAmount, totalAmount;
    
    if (pData?.items?.length > 0 && isManualOverride && !hasRealInvoiceData) {
        // Admin a modificat manual / Calcul salvat în DB — respectăm exact ce a pus
        items = pData.items;
        const rawSubtotal = items.reduce((s, i) => (i.isHeader || i.isSubtotal) ? s : s + ((Number(i.qty) || 0) * (Number(i.price) || 0)), 0);
        activeDiscountPct = Number(pData.discountPct || 0);
        discountAmount = pData.discountAmount !== undefined ? Number(pData.discountAmount) : (rawSubtotal * activeDiscountPct / 100);
        subtotal = Math.max(0, rawSubtotal - discountAmount);
        vatAmount = subtotal * (vatRate / 100);
        totalAmount = subtotal + vatAmount;
    } else {
        // Calcul automat din Tarife (inclusiv date reale daca e vizualizare factura)
        const calcResult = buildQuoteItems(wo, pricingSettings, { isInvoice: isInvoiceView, useInvoiceData: isInvoiceView });
        
        // Filtrăm discount-urile din items (le afișăm separat în footer)
        const allItems = calcResult.items;
        const discountItems = allItems.filter(i => i.type === 'discount');
        const nonDiscountItems = allItems.filter(i => i.type !== 'discount');
        
        // Traduceri FR pentru PDF
        items = nonDiscountItems.map(item => {
            if (item.isHeader || item.isSubtotal) return item;
            let desc = item.desc;
            if (desc) {
                desc = desc.replace(/Chape(\s+\d+)?\s*-\s*Baz[aăâ]/gi, 'Pose de chape$1');
                desc = desc.replace(/Chape(\s+\d+)?\s*-\s*Base/gi, 'Pose de chape$1');
                desc = desc.replace(/Chape(\s+\d+)?\s*-\s*(?:Grosime|Épaisseur) Extra/gi, 'Épaisseur supplémentaire$1');
                desc = desc.replace(/Ajustement prix minimum chantier/gi, 'Forfait minimum chantier');
            }
            return { ...item, desc };
        });
        
        // subtotal = net (care include deja discountul)
        subtotal = calcResult.net;
        discountAmount = discountItems.reduce((s, i) => s + Math.abs(i.qty * i.price), 0);
        activeDiscountPct = calcResult.breakdown.globalDiscountPct;
        vatAmount = calcResult.vatAmount;
        totalAmount = calcResult.totalGross;
    }



    return (
        <div className="w-full min-h-full font-sans bg-slate-50 print:bg-white p-4 md:p-8">

            <div id="proforma-print-sheet" className="max-w-[800px] mx-auto bg-white p-8 md:p-12 shadow-sm rounded-xl border border-slate-200 print:shadow-none print:border-none print:p-0">
                {/* Header Top: Logo and Invoice Title */}
                <div className="flex justify-between items-center bg-slate-50/70 border border-slate-100 rounded-2xl px-6 py-4 mb-6 print:bg-transparent print:border-none print:p-0">
                    <div>
                        {tenant?.logo_url ? (
                            <img src={tenant.logo_url} alt="Logo" className="h-12 object-contain" />
                        ) : (
                            <div className="flex items-baseline gap-2">
                                <h1 className="text-2xl font-extrabold text-slate-800">{tenant?.name || 'Davide Chape'}</h1>
                                <span className="text-base font-bold text-slate-400">(SRL)</span>
                            </div>
                        )}
                    </div>
                    <div className="text-right flex items-center gap-6">
                        <div className="text-right">
                            <h2 className="text-sm font-bold text-slate-700 uppercase tracking-widest leading-tight">
                                {isInvoiceView ? (
                                    tL('invoice_title') === 'invoice_title' ? 'FACTURE' : tL('invoice_title')
                                ) : (
                                    tL('proforma')
                                )}
                            </h2>
                            <p className="text-xs font-bold text-slate-400 mt-0.5 uppercase tracking-wider whitespace-nowrap">
                                N° {isInvoiceView ? (wo.invoice_number || '—') : (wo.quote_number || '—')}
                            </p>
                        </div>
                        <div className="text-sm text-slate-500 flex flex-col gap-1 items-end border-l border-slate-200 pl-6">
                            {(() => {
                                const docDate = isInvoiceView
                                    ? new Date(wo.invoiced_at || wo.proforma_issued_at || Date.now())
                                    : new Date(wo.proforma_issued_at || Date.now());
                                const dueDate = new Date(docDate.getTime() + 86400000 * 30);
                                return (
                                    <>
                                        <p className="bg-white/60 px-2 py-0.5 rounded-md border border-slate-200/50">{tL('date')} <strong>{docDate.toLocaleDateString('fr-FR')}</strong></p>
                                        {isInvoiceView && (
                                            <p className="bg-white/60 px-2 py-0.5 rounded-md border border-slate-200/50">{tL('due')} <strong>{dueDate.toLocaleDateString('fr-FR')}</strong></p>
                                        )}
                                    </>
                                );
                            })()}
                        </div>
                    </div>
                </div>

                {/* Header Middle: Supplier and Client Details (Same Row, Identical Cards) */}
                <div className="flex gap-6 mb-8">
                    <div className="flex-1 bg-white border border-slate-200/70 shadow-sm rounded-2xl p-4 print:border-none print:shadow-none print:p-0 print:pr-4">
                        <h3 className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">{tL('supplier')}</h3>
                        <p className="font-bold text-slate-800 text-base mb-1">{tenant?.name || 'Davide Chape SRL'}</p>
                        <div className="text-sm text-slate-600 leading-snug">
                            <p>TVA: BE 0785.292.895</p>
                            <p>Gemeentehuisstraat 27/5, 1740 Ternat</p>
                            <p>Flandre, Belgique</p>
                        </div>
                    </div>
                    <div className="flex-1 bg-white border border-slate-200/70 shadow-sm rounded-2xl p-4 text-right print:border-none print:shadow-none print:p-0 print:pl-4">
                        <h3 className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">À L'ATTENTION DE</h3>
                        <p className="font-bold text-slate-800 text-base mb-1">{cName || tL('client_none')}</p>
                        <p className="text-sm text-slate-600 whitespace-pre-wrap leading-snug">{cDetails}</p>
                    </div>
                </div>

                <div className="space-y-2 mb-12">
                    <div className="flex sm:hidden print:hidden items-center justify-between px-3 py-2 text-[10px] font-black uppercase tracking-widest text-slate-400">
                        <span>{tL('desc')}</span>
                        <span>{isInvoiceView ? tL('subtotal_eur', 'Sous-total (EUR)') : tL('amount', 'Montant')}</span>
                    </div>
                    <div className="hidden sm:grid print:grid grid-cols-12 gap-3 sm:gap-4 px-4 py-2 text-[10px] font-black uppercase tracking-widest text-slate-400">
                        <div className={isInvoiceView ? "col-span-4" : "col-span-5"}>{tL('desc')}</div>
                        <div className="col-span-1 text-center">{tL('qty')}</div>
                        <div className="col-span-2 text-center">{tL('unit', 'UNITÉ')}</div>
                        <div className="col-span-2 text-right">{tL('price')}</div>
                        {isInvoiceView && <div className="col-span-1 text-right">TVA</div>}
                        <div className="col-span-2 text-right">{isInvoiceView ? tL('subtotal_eur', 'Sous-total (EUR)') : tL('amount', 'Montant')}</div>
                    </div>
                    {items.map((item, idx) => (
                        item.isHeader ? (
                            <div key={item.id || idx} className="grid grid-cols-12 gap-3 sm:gap-4 px-4 sm:px-5 py-2.5 bg-slate-900 rounded-xl items-center break-inside-avoid mt-4 first:mt-0 shadow-xs">
                                <div className="col-span-12 font-black text-[12px] uppercase tracking-wider" style={{ color: '#F7CA31' }}>{item.headerLabel}</div>
                            </div>
                        ) : item.isSubtotal ? (
                            <div key={item.id || idx} className="grid grid-cols-12 gap-2 sm:gap-4 px-3 sm:px-5 py-2.5 bg-slate-100/80 rounded-xl border border-slate-200/80 items-center break-inside-avoid my-1.5 font-bold">
                                <div className="col-span-8 sm:col-span-10 text-right pr-2 text-slate-600 text-xs sm:text-sm font-semibold uppercase tracking-wider">
                                    {item.subtotalLabel} :
                                </div>
                                <div className="col-span-4 sm:col-span-2 text-right text-slate-900 text-xs sm:text-sm font-black whitespace-nowrap tabular-nums">
                                    {Number(item.subtotalAmount || 0).toFixed(2)} EUR
                                </div>
                            </div>
                        ) : (
                        <div key={item.id || idx} className="bg-slate-50 rounded-2xl border border-slate-100 break-inside-avoid mt-1">
                            {/* Mobile stacked row (< sm, hidden in print) */}
                            <div className="flex sm:hidden print:hidden items-center justify-between gap-3 px-3.5 py-3">
                                <div className="min-w-0 flex-1">
                                    <p className="font-semibold text-slate-800 text-[13px] leading-snug break-words">{item.desc}</p>
                                    <p className="text-[11px] font-semibold text-slate-500 mt-0.5 tabular-nums">
                                        {item.qty} <span className="uppercase">{item.unit || 'm²'}</span> × {Number(item.price).toFixed(2)} €{isInvoiceView ? ` · TVA ${vatRate > 0 ? `${vatRate}%` : '0%'}` : ''}
                                    </p>
                                </div>
                                <div className="shrink-0 text-right font-black text-slate-900 text-[13.5px] tabular-nums whitespace-nowrap">
                                    {(item.qty * item.price).toFixed(2)} €
                                </div>
                            </div>
                            {/* Desktop & Print row */}
                            <div className="hidden sm:grid print:grid grid-cols-12 gap-3 sm:gap-4 px-5 py-4 items-center">
                                <div className={isInvoiceView ? "col-span-4 min-w-0" : "col-span-5 min-w-0"}>
                                    <p className="font-medium text-slate-800 text-sm break-words">{item.desc}</p>
                                    {idx === 0 && (wo.site_name || wo.site_address) && (
                                        <div className="mt-2 text-xs text-slate-500">
                                            <span className="font-semibold">{tL('address')} (Chantier):</span>{' '}
                                            {wo.site_name && <span>{wo.site_name}</span>}
                                            {wo.site_name && wo.site_address && <span> - </span>}
                                            {wo.site_address && <span>{wo.site_address}</span>}
                                        </div>
                                    )}
                                </div>
                                <div className="col-span-1 text-center text-slate-600 font-medium text-sm tabular-nums whitespace-nowrap">{item.qty}</div>
                                <div className="col-span-2 text-center text-slate-500 font-bold text-[10px] uppercase whitespace-nowrap">{item.unit || 'm²'}</div>
                                <div className="col-span-2 text-right text-slate-600 text-sm tabular-nums whitespace-nowrap">{Number(item.price).toFixed(2)}</div>
                                {isInvoiceView && <div className="col-span-1 text-right text-slate-600 text-sm tabular-nums whitespace-nowrap">{vatRate > 0 ? `${vatRate}%` : '0,0%'}</div>}
                                <div className="col-span-2 text-right font-bold text-slate-800 text-sm tabular-nums whitespace-nowrap">{(item.qty * item.price).toFixed(2)}</div>
                            </div>
                        </div>
                        )
                    ))}
                </div>

                <div className="flex justify-end mb-12">
                    <div className="w-[450px] print:w-[350px]">
                        {isInvoiceView ? (
                            <>
                                <div className="flex justify-between mb-2">
                                    <span className="font-bold text-slate-800 text-sm">{tL('subtotal', 'Sous-total :')}</span>
                                    <span className="font-bold text-slate-800 whitespace-nowrap text-sm">{(subtotal + discountAmount).toFixed(2)} EUR</span>
                                </div>
                                {discountAmount > 0 && (
                                    <div className="flex justify-between mb-2 text-green-600">
                                        <span className="font-bold text-sm">{activeDiscountPct > 0 ? `Remise Chape (${activeDiscountPct}%)` : 'Remise Chape'}</span>
                                        <span className="font-bold whitespace-nowrap">- {discountAmount.toFixed(2)} EUR</span>
                                    </div>
                                )}
                                {useVat && vatRate > 0 ? (
                                    <div className="flex justify-between mb-6">
                                        <span className="font-bold text-slate-800 text-sm">{tL('vat_rate', 'TVA {{rate}}% :').replace('{{rate}}', vatRate)}</span>
                                        <span className="font-bold text-slate-800 whitespace-nowrap text-sm">{vatAmount.toFixed(2)} EUR</span>
                                    </div>
                                ) : (
                                    <div className="mb-6">
                                        <div className="flex justify-between items-center mb-1">
                                            <span className="font-bold text-slate-800 text-sm">{tL('vat_0_auto', 'TVA 0,0% Autoliquidation :')}</span>
                                            <div className="flex gap-12 items-center">
                                                <span className="font-bold text-slate-800 whitespace-nowrap text-sm">{subtotal.toFixed(2)} EUR</span>
                                                <span className="font-bold text-slate-800 whitespace-nowrap text-sm">0,00 EUR</span>
                                            </div>
                                        </div>
                                        <span className="text-sm text-slate-500 block w-full">{tL('autoliquidation', 'Autoliquidation')}</span>
                                    </div>
                                )}
                            </>
                        ) : (
                            <>
                                {discountAmount > 0 && (
                                    <div className="flex justify-between mb-2 text-green-600">
                                        <span className="font-bold text-sm">{activeDiscountPct > 0 ? `Remise Chape (${activeDiscountPct}%)` : 'Remise Chape'}</span>
                                        <span className="font-bold whitespace-nowrap">- {discountAmount.toFixed(2)} EUR</span>
                                    </div>
                                )}
                            </>
                        )}
                        <div className="flex justify-between py-3 px-4 rounded-xl mt-2 font-black text-base bg-slate-900" style={{ color: '#F7CA31' }}>
                            <span>{tL('total_label', 'Total :')}</span>
                            <span>{totalAmount.toFixed(2)} EUR</span>
                        </div>
                    </div>
                </div>

                {wo?.prices?._modified_by && (
                    <div className="mb-8 p-3 bg-amber-50 rounded-lg border border-amber-100 text-sm text-amber-800 print:bg-transparent print:border-none print:p-0 print:mb-6 print:text-slate-600 print:italic">
                        * {tL('prices_modified_note', 'Les prix de ce document ont été ajustés manuellement par')} {wo.prices._modified_by} {tL('prices_modified_on', 'le')} {new Date(wo.prices._modified_at).toLocaleDateString('fr-FR')}
                    </div>
                )}

                {/* Info Bancaires & Commentaires */}
                <div className="flex flex-col gap-4 mb-8">
                    {isInvoiceView && (
                        <div className="border border-slate-200 rounded-xl overflow-hidden print:rounded-none">
                            <div className="bg-slate-50 px-4 py-2 border-b border-slate-200 text-sm font-normal text-slate-700 print:bg-slate-100">{tL('bank_info', 'Informations bancaires')}</div>
                            <div className="p-4 text-sm text-slate-700 leading-relaxed">
                                <p>{tenant?.name || 'DAVIDE CHAPE'}</p>
                                <p>IBAN: BE46363221149936 | BIC: BBRUBEBB</p>
                                <p>IBAN: BE97733069599449 | BIC: KREDBEBB</p>
                                <br/>
                                <p>{tL('payment_ref', 'Référence de Paiement :')} <span className="font-medium">{isInvoiceView ? (wo.invoice_number || '') : (wo.quote_number || '')}</span></p>
                            </div>
                        </div>
                    )}
                    
                    <div className={`${isInvoiceView ? 'border border-slate-200 rounded-xl overflow-hidden print:rounded-none' : ''}`}>
                        {isInvoiceView && <div className="bg-slate-50 px-4 py-2 border-b border-slate-200 text-sm font-normal text-slate-700 print:bg-slate-100">{tL('comments', 'Commentaires')}</div>}
                        <div className={`${isInvoiceView ? 'p-4' : 'pt-2'} text-sm text-slate-700 leading-relaxed text-justify`}>
                            {isInvoiceView ? (
                                vatRate === 0 ? (
                                    tL('invoice_comment', 'Autoliquidation : en l’absence de contestation par écrit, dans un délai d’un mois à compter de la réception de la facture, le client est présumé reconnaître qu’il est un assujetti tenu au dépôt de déclarations périodiques. Si cette condition n’est pas remplie, le client endossera, par rapport à cette condition, la responsabilité quant au paiement de la taxe, des intérêts et des amendes dus (nouvel article 20, §3 AR n° 1).')
                                ) : (
                                    tL('invoice_comment_b2c', `TVA applicable (${vatRate}%) incluse conformément à la législation belge. Facture payable sous 30 jours à compter de la date d’émission.`)
                                )
                            ) : (
                                <>
                                    <p className="font-medium mb-1">{tL('quote_comment_1', 'Le devis total exclut la TVA :')}</p>
                                    <p>{tL('quote_comment_2', 'pour les nouvelles constructions TVA 21%')}</p>
                                    <p>{tL('quote_comment_3', 'pour les renouvellements TVA 6%')}</p>
                                    <p>{tL('quote_comment_4', 'pour les entreprises disposant de numéros de TVA, autoliquidation et TVA non appliquée')}</p>
                                </>
                            )}
                        </div>
                    </div>
                </div>

                <div className="text-sm text-slate-600 mt-auto pt-8 border-t border-slate-100">
                    <p className="mb-1 uppercase">{tenant?.name || 'DAVIDE CHAPE'}, Gemeentehuisstraat 27/5, 1740, Ternat, Flandre, Belgique</p>
                    <p className="mb-1">TVA: BE0785292895</p>
                    <p>Téléphone: 0493.37.07.77 | Email: info@davidechape.be</p>
                </div>
            </div>

        </div>
    )
}
