import MobileAgenda from "./MobileAgenda";
import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Calendar as CalendarIcon, Clock, MapPin, Hand, Sun, CloudSun, Cloud, CloudFog, CloudDrizzle, CloudRain, CloudSnow, CloudLightning, Loader2, AlertTriangle, Edit2, Trash2, Plus, CheckCircle2, Maximize2, Minimize2, Scan, Shrink, Truck, Building2, Star, Search, X, Move, Layers, MessageCircle, Send, Mail, Check, CheckCheck, Copy, Share2 } from 'lucide-react';
import { format, addDays, startOfWeek, isSameDay, isSameWeek } from 'date-fns';
import { ro, enUS, nl, fr, de } from 'date-fns/locale';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useUIStore } from '../store/uiStore';
import { useTenantStore } from '../store/tenantStore';
import api from '../lib/api';
import WeatherWidget from './WeatherWidget';
import DateMismatchGuardModal, { getReminderDateMismatch, parseFlexDate } from './DateMismatchGuardModal';
import { evaluateTeamDaySchedule, estimateSingleOrderDuration, DEFAULT_TRUCK_SCHEDULE, formatEstimatedEndClock, parseHHMMToMinutes } from '../utils/workDurationEstimator';
import { prunePlanningCaches } from '../utils/planningCache';

const PUBLIC_HOLIDAYS_BE = [
    { date: '2025-01-01', name: 'Nieuwjaar' },
    { date: '2025-04-21', name: 'Paasmaandag' },
    { date: '2025-05-01', name: 'Fête du Travail' },
    { date: '2025-05-29', name: 'Ascension' },
    { date: '2025-06-09', name: 'Lundi de Pentecôte' },
    { date: '2025-07-21', name: 'Fête Nationale' },
    { date: '2025-08-15', name: 'L\'Assomption' },
    { date: '2025-11-01', name: 'Toussaint' },
    { date: '2025-11-11', name: 'Armistice' },
    { date: '2025-12-25', name: 'Noël' },
    { date: '2026-01-01', name: 'Nieuwjaar' },
    { date: '2026-04-06', name: 'Paasmaandag' },
    { date: '2026-05-01', name: 'Fête du Travail' },
    { date: '2026-05-14', name: 'Ascension' },
    { date: '2026-05-25', name: 'Lundi de Pentecôte' },
    { date: '2026-07-21', name: 'Fête Nationale' },
    { date: '2026-08-15', name: 'L\'Assomption' },
    { date: '2026-11-01', name: 'Toussaint' },
    { date: '2026-11-11', name: 'Armistice' },
    { date: '2026-12-25', name: 'Noël' },
    { date: '2027-01-01', name: 'Nieuwjaar' },
    { date: '2027-03-29', name: 'Paasmaandag' },
    { date: '2027-05-01', name: 'Fête du Travail' },
    { date: '2027-05-06', name: 'Ascension' },
    { date: '2027-05-17', name: 'Lundi de Pentecôte' },
    { date: '2027-07-21', name: 'Fête Nationale' },
    { date: '2027-08-15', name: 'L\'Assomption' },
    { date: '2027-11-01', name: 'Toussaint' },
    { date: '2027-11-11', name: 'Armistice' },
    { date: '2027-12-25', name: 'Noël' }
];

const getUpcomingHolidays = (count = 4) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const upcoming = [];
    for (const holiday of PUBLIC_HOLIDAYS_BE) {
        const hDate = new Date(holiday.date);
        hDate.setHours(0, 0, 0, 0);
        if (hDate > today) {
            upcoming.push(holiday);
            if (upcoming.length === count) break;
        }
    }
    return upcoming;
};

const calculateOrderSand = (wo) => {
    let autoSandKg = parseFloat(wo.route_sand_kg) || 0;
    
    if (autoSandKg === 0) {
        if (wo.volumes && wo.volumes.length > 0) {
            wo.volumes.forEach(vol => {
                const surface = parseFloat(vol.quantity) || 0;
                const thickness = parseFloat(vol.thickness) || 0;
                autoSandKg += (surface * thickness * 16);
            });
        } else {
            const fallbackSurface = parseFloat(wo.surface_area) || parseFloat(wo.surface) || parseFloat(wo.surface_m2) || 0;
            const fallbackThick = parseFloat(wo.thickness) || parseFloat(wo.thickness_cm) || 0;
            autoSandKg = fallbackSurface * fallbackThick * 16;
        }
    }
    
    return autoSandKg / 1000;
};

export const formatAddressCityFirst = (address) => {
    if (!address) return '';
    const parts = address.split(',').map(p => p.trim()).filter(Boolean);
    const nonCountry = parts.filter(p => !/^(belgique|belgie|belgië|belgium|belgia|france|nederland|luxembourg|romania|românia)$/i.test(p));
    const list = nonCountry.length > 0 ? nonCountry : parts;

    const streetPrefixRe = /^(rue|av\.?|avenue|chauss[eé]e|clos|boulevard|bd\.?|place|dr[eè]ve|chemin|route|all[eé]e|impasse|square|sentier|steenweg|straat|laan|weg|plein|dreef)\b/i;

    // 1. Prefer a part with a 4-digit postal code that is not a street name
    const zipCityPart = list.find(p => /\b\d{4}\b/.test(p) && !streetPrefixRe.test(p));
    if (zipCityPart) {
        const cleaned = zipCityPart.replace(/\b\d{4,6}\b/g, '').replace(/^[-,\s]+|[-,\s]+$/g, '').trim();
        if (cleaned) {
            return cleaned === cleaned.toUpperCase() && cleaned.length > 3
                ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase()
                : cleaned;
        }
    }

    // 2. If second part exists and isn't a street, clean digits from it
    if (list.length >= 2 && !streetPrefixRe.test(list[1])) {
        const cleaned = list[1].replace(/\d+/g, '').replace(/^[-,\s]+|[-,\s]+$/g, '').trim();
        if (cleaned) {
            return cleaned === cleaned.toUpperCase() && cleaned.length > 3
                ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase()
                : cleaned;
        }
    }

    // 3. Fallback to first part without postal code
    const firstClean = list[0].replace(/\b\d{4,6}\b/g, '').replace(/^[-,\s]+|[-,\s]+$/g, '').trim();
    if (firstClean) {
        return firstClean === firstClean.toUpperCase() && firstClean.length > 3
            ? firstClean.charAt(0).toUpperCase() + firstClean.slice(1).toLowerCase()
            : firstClean;
    }
    return address;
};

const EMPTY_ARRAY = [];

export default function ShortWorksCalendar({ 
    isCalendarFull,
    toggleCalendarFullscreen,
    workOrders = EMPTY_ARRAY, 
    teams = EMPTY_ARRAY,
    clients = EMPTY_ARRAY,
    onOrderRescheduled, 
    onTeamDrop, 
    onClientDrop,
    onTeamDropOnEmpty,
    onClientDropOnEmpty,
    onEmptyCellClick,
    onOrderClick,
    onOrderEdit,
    onOrderComplete,
    onDateRangeChange,
    isPartner = false,
    apiClient = api,
    apiBasePath = '/admin/work-orders'
}) {
    const [currentDate, setCurrentDate] = useState(() => {
        const params = new URLSearchParams(window.location.search);
        const dateParam = params.get('date');
        if (dateParam) {
            const parsed = new Date(dateParam + 'T00:00:00');
            if (!isNaN(parsed.getTime())) return parsed;
        }
        return new Date();
    });
    const [syncing, setSyncing] = useState(false);
    const [isScrollable, setIsScrollable] = useState(false);
    const hasAutoScrolled = useRef(false); // prevent re-jumping on data refresh
    const lastSwipeTime = useRef(0); // prevent accidental click after scroll
    const [showScrollHint, setShowScrollHint] = useState(false);
    const [isDragging, setIsDragging] = useState(false);
    const [draggedOrder, setDraggedOrder] = useState(null);
    const draggedWoRef = useRef(null);
    const edgeNavTimerRef = useRef(null);
    const [dragEdgeHover, setDragEdgeHover] = useState(null); // -1 | 1 | null
    const [hoveredOrder, setHoveredOrder] = useState(null);
    const [hoveredDay, setHoveredDay] = useState(null);
    const [orderToDelete, setOrderToDelete] = useState(null);
    const [animatingOrder, setAnimatingOrder] = useState(null);
    const [deletedIds, setDeletedIds] = useState(new Set()); // Optimistic UI for instant deletion
    const [pendingReschedule, setPendingReschedule] = useState(null);
    const [heldOrder, setHeldOrder] = useState(null); // the work order stored in the holding area
    const [planningTime, setPlanningTime] = useState('08:00');
    const [planningNotify, setPlanningNotify] = useState(false);
    const [isSelectingForHolding, setIsSelectingForHolding] = useState(false);
    const [resizingOrder, setResizingOrder] = useState(null); // { id, duration }
    const [reminderModalOrder, setReminderModalOrder] = useState(null);
    const [reminderLang, setReminderLang] = useState('fr');
    const [reminderMode, setReminderMode] = useState('reminder'); // 'reminder' | 'live_track'
    const [reminderText, setReminderText] = useState('');
    const [sendingReminder, setSendingReminder] = useState(false);
    const [dateMismatchGuard, setDateMismatchGuard] = useState(null);
    const [reschedulingFromGuard, setReschedulingFromGuard] = useState(false);
    const [quickRescheduleDate, setQuickRescheduleDate] = useState('');
    const [togglingConfirm, setTogglingConfirm] = useState(false);
    const [remindedOrderIds, setRemindedOrderIds] = useState(new Set());
    const [remindedChannelsById, setRemindedChannelsById] = useState({});
    const [confirmedOrderIds, setConfirmedOrderIds] = useState(new Set());
    const [unconfirmedOrderIds, setUnconfirmedOrderIds] = useState(new Set());
    const [copiedQuickLiveLink, setCopiedQuickLiveLink] = useState(false);

    const getHistorySinceLastDateChange = (dateHistory) => {
        if (!Array.isArray(dateHistory)) return { currentHist: [], lastChangeTs: null };
        let lastChangeIdx = -1;
        let lastChangeTs = null;
        dateHistory.forEach((h, idx) => {
            if (h && h.action === 'changed_by_admin') {
                lastChangeIdx = idx;
                lastChangeTs = h.timestamp || null;
            }
        });
        return {
            currentHist: lastChangeIdx >= 0 ? dateHistory.slice(lastChangeIdx + 1) : dateHistory,
            lastChangeTs
        };
    };

    const isTsAfterChange = (ts, lastChangeTs) => {
        if (!ts) return false;
        if (!lastChangeTs) return true;
        const t1 = new Date(ts).getTime();
        const t2 = new Date(lastChangeTs).getTime();
        if (!isNaN(t1) && !isNaN(t2)) return t1 >= t2;
        return String(ts) >= String(lastChangeTs);
    };

    const getOrderReminderState = (wo) => {
        if (!wo) return { isConfirmed: false, isSent: false, issueType: null, requestedDate: null, issueMessage: null };
        const { currentHist, lastChangeTs } = getHistorySinceLastDateChange(wo.date_history);
        const issueAt = wo.prices?.reminder_issue_at;
        const validIssue = (!lastChangeTs || !issueAt || isTsAfterChange(issueAt, lastChangeTs))
            ? (wo.prices?.reminder_issue_type || (wo.reschedule_requested ? 'reschedule' : null))
            : null;
        const issueType = !unconfirmedOrderIds.has(wo.id) && !confirmedOrderIds.has(wo.id)
            ? validIssue
            : null;
        const requestedDate = wo.prices?.reminder_requested_date || wo.reschedule_requested_date || null;
        const issueMessage = wo.prices?.reminder_issue_message || wo.reschedule_reason || null;

        const validReminderConfirmedAt = isTsAfterChange(wo.reminder_confirmed_at, lastChangeTs)
            ? wo.reminder_confirmed_at
            : (isTsAfterChange(wo.prices?.reminder_confirmed_at, lastChangeTs) ? wo.prices?.reminder_confirmed_at : null);

        const hasDbConfirm = Boolean(
            validReminderConfirmedAt ||
            currentHist.some(h => h && ['confirmed_by_client', 'confirmed_by_client_message', 'confirmed_manually'].includes(h.action))
        );
        const isConfirmed = !issueType && !unconfirmedOrderIds.has(wo.id) && (confirmedOrderIds.has(wo.id) || hasDbConfirm);

        const validReminderSentAt = isTsAfterChange(wo.reminder_sent_at, lastChangeTs)
            ? wo.reminder_sent_at
            : (isTsAfterChange(wo.prices?.reminder_sent_at, lastChangeTs) ? wo.prices?.reminder_sent_at : null);

        const isSent = Boolean(
            remindedOrderIds.has(wo.id) ||
            validReminderSentAt ||
            currentHist.some(h => h && h.action === 'reminder_sent')
        );
        const rawChannels = remindedChannelsById[wo.id] || wo.prices?.reminder_channels || null;
        const sentWhatsapp = isSent
            ? (rawChannels && typeof rawChannels.whatsapp === 'boolean'
                ? rawChannels.whatsapp
                : Boolean(wo.client_phone))
            : false;
        const sentEmail = isSent
            ? (rawChannels && typeof rawChannels.email === 'boolean'
                ? rawChannels.email
                : Boolean(wo.client_email))
            : false;
        return {
            isConfirmed,
            isSent,
            sentWhatsapp: isSent && !sentWhatsapp && !sentEmail ? true : sentWhatsapp,
            sentEmail: isSent && !sentWhatsapp && !sentEmail ? true : sentEmail,
            issueType,
            requestedDate,
            issueMessage
        };
    };

    // Notify parent when user navigates to another month/date so it can lazy-load that window on demand
    useEffect(() => {
        if (typeof onDateRangeChange === 'function' && currentDate) {
            onDateRangeChange(currentDate);
        }
    }, [currentDate, onDateRangeChange]);

    // Poll every 15s ONLY for the specific pending-reminder IDs (a few KB, not all 896 orders!) and ONLY when tab is visible
    useEffect(() => {
        if (isPartner) return;
        const todayStr = format(new Date(), 'yyyy-MM-dd');
        const pendingReminderIds = (workOrders || [])
            .filter(wo => {
                const woDateStr = (wo.start_date || wo.deadline_date || '').split('T')[0];
                if (woDateStr && woDateStr < todayStr) return false;
                if (wo.status === 'completed' || wo.status === 'done') return false;
                const { isConfirmed, isSent } = getOrderReminderState(wo);
                return isSent && !isConfirmed;
            })
            .map(wo => wo.id)
            .filter(Boolean);
        if (pendingReminderIds.length === 0) return;

        const timer = setInterval(async () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            try {
                const res = await apiClient.get(`${apiBasePath}?slim=true&ids=${encodeURIComponent(pendingReminderIds.join(','))}`);
                const list = Array.isArray(res.data) ? res.data : [];
                const newlyConfirmed = [];
                list.forEach(item => {
                    const { lastChangeTs } = getHistorySinceLastDateChange(item.date_history);
                    const sentTs = item.reminder_sent_at || item.prices?.reminder_sent_at || null;
                    const refTs = (sentTs && (!lastChangeTs || String(sentTs) > String(lastChangeTs))) ? sentTs : lastChangeTs;
                    const confTs = item.reminder_confirmed_at || item.prices?.reminder_confirmed_at || null;
                    const validConfTs = (confTs && isTsAfterChange(confTs, refTs)) ? confTs : null;
                    if (validConfTs) {
                        newlyConfirmed.push(item.id);
                    }
                });
                if (newlyConfirmed.length > 0) {
                    setUnconfirmedOrderIds(prev => {
                        const next = new Set(prev);
                        newlyConfirmed.forEach(id => next.delete(id));
                        return next;
                    });
                    setConfirmedOrderIds(prev => {
                        const next = new Set(prev);
                        newlyConfirmed.forEach(id => next.add(id));
                        return next;
                    });
                }
            } catch (e) {}
        }, 15000);

        return () => clearInterval(timer);
    }, [workOrders, remindedOrderIds, confirmedOrderIds, unconfirmedOrderIds, isPartner, apiBasePath]);

    const buildReminderMessage = (wo, langCode) => {
        if (!wo) return '';
        const clientName = (wo.client_name && wo.client_name !== 'None') ? wo.client_name : (wo.title || 'Client');
        const rawDate = (wo.start_date || wo.deadline_date || '').split('T')[0];
        let dateFormatted = rawDate;
        if (rawDate && rawDate.includes('-')) {
            const [y, m, d] = rawDate.split('-');
            if (y && m && d) dateFormatted = `${d}/${m}/${y}`;
        }
        const confirmKey = wo.token || wo.id;
        const confirmUrl = `https://davidechape.pontaj.app/confirm/${confirmKey}?lang=${langCode}`;

        if (langCode === 'nl') {
            return `Hallo ${clientName},\n\nWij herinneren u eraan dat uw chapewerken gepland staan op ${dateFormatted}.\n\nU kunt rechtstreeks op dit WhatsApp-bericht antwoorden :\n✅ Antwoord OK om de datum te bevestigen\n📅 Antwoord VERPLAATSEN + gewenste datum (bv. VERPLAATSEN 28.11 of 2 dec) om een andere datum aan te vragen (onder voorbehoud van bevestiging door ons team)\n❌ Antwoord ANNULEREN om te annuleren\n\n🔗 Of beheer uw afspraak online :\n${confirmUrl}\n\nMet vriendelijke groet,\nHet Davide Chape Team`;
        }
        if (langCode === 'en') {
            return `Hello ${clientName},\n\nWe remind you that your screed works are scheduled for ${dateFormatted}.\n\nYou can reply directly to this WhatsApp message :\n✅ Reply OK to confirm the date\n📅 Reply RESCHEDULE + preferred date (e.g. RESCHEDULE 28.11 or 2 dec) to request another date (subject to confirmation by our team)\n❌ Reply CANCEL to cancel the appointment\n\n🔗 Or manage your appointment online :\n${confirmUrl}\n\nBest regards,\nThe Davide Chape Team`;
        }
        return `Bonjour ${clientName},\n\nNous vous rappelons que vos travaux de chape sont planifiés pour le ${dateFormatted}.\n\nVous pouvez répondre directement à ce message WhatsApp :\n✅ Répondez OK pour confirmer la date\n📅 Répondez REPORT + la date souhaitée (ex: REPORT 28.11 ou 2 déc) pour demander une autre date (sous réserve de confirmation par notre équipe)\n❌ Répondez ANNULER pour annuler l'intervention\n\n🔗 Ou gérez votre rendez-vous en ligne :\n${confirmUrl}\n\nCordialement,\nL'équipe Davide Chape`;
    };

    const getLiveTrackUrl = (wo, langCode) => {
        const rawToken = (wo?.token || '').trim();
        if (rawToken.length >= 10) {
            return `https://davidechape.pontaj.app/t/${rawToken.slice(0, 10)}?lang=${langCode}`;
        }
        const trackKey = rawToken || wo?.id;
        return `https://davidechape.pontaj.app/track/${trackKey}?lang=${langCode}`;
    };

    const buildLiveTrackMessage = (wo, langCode) => {
        const clientName = (wo.client_name && wo.client_name !== 'None') ? wo.client_name : (wo.title || 'Client');
        const trackUrl = getLiveTrackUrl(wo, langCode);
        if (langCode === 'nl') {
            return `Hallo ${clientName},\n\nOns team is onderweg naar uw werf! 🚛\n\nVolg de aankomst van onze vrachtwagen live op de kaart (tijdelijke link, enkel vandaag geldig tot aankomst) :\n${trackUrl}\n\nMet vriendelijke groet,\nHet Davide Chape Team`;
        }
        if (langCode === 'en') {
            return `Hello ${clientName},\n\nOur team is on the way to your site! 🚛\n\nTrack our truck's arrival live on the map (temporary link, valid today only until arrival):\n${trackUrl}\n\nBest regards,\nThe Davide Chape Team`;
        }
        return `Bonjour ${clientName},\n\nNotre équipe est en route vers votre chantier ! 🚛\n\nSuivez l'arrivée de notre camion en direct sur la carte (lien temporaire, valable uniquement aujourd'hui jusqu'à l'arrivée) :\n${trackUrl}\n\nCordialement,\nL'équipe Davide Chape`;
    };

    const isLiveLinkEligibleToday = (wo) => {
        if (!wo) return false;
        if (['completed', 'done', 'cancelled'].includes(wo.status)) return false;
        const woDateStr = (wo.start_date || wo.deadline_date || '').split('T')[0];
        const todayStr = format(new Date(), 'yyyy-MM-dd');
        if (woDateStr !== todayStr) return false;
        const gpsState = todayPresence?.[String(wo.id)]?.state;
        if (gpsState === 'at_site' || gpsState === 'departed') return false;
        if (wo.prices?.gps_arrived_at || wo.prices?.gps_departed_at) return false;
        return true;
    };

    const handleQuickCopyLiveLink = async (wo, langCode) => {
        const url = getLiveTrackUrl(wo, langCode);
        try {
            await navigator.clipboard.writeText(url);
        } catch {
            const ta = document.createElement('textarea');
            ta.value = url;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        }
        setCopiedQuickLiveLink(true);
        setTimeout(() => setCopiedQuickLiveLink(false), 2200);
        showToast(t('planning.live_link_copied', 'Lien live copié !'), 'success');
    };

    const handleQuickShareLiveLink = async (wo, langCode) => {
        const msg = buildLiveTrackMessage(wo, langCode);
        const clientName = (wo.client_name && wo.client_name !== 'None') ? wo.client_name : (wo.title || 'Client');
        if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
            try {
                await navigator.share({
                    title: `Davide Chape — ${clientName}`,
                    text: msg,
                });
                return;
            } catch (err) {
                if (err?.name === 'AbortError') return;
            }
        }
        window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
    };

    const handleOpenReminderModal = (wo, e) => {
        e.stopPropagation();
        e.preventDefault();
        const rawLang = (wo.client_language || 'fr').toLowerCase().split('-')[0].trim();
        const initLang = ['fr', 'nl', 'en'].includes(rawLang) ? rawLang : 'fr';
        const { isConfirmed, issueType } = getOrderReminderState(wo);
        const initMode = (isLiveLinkEligibleToday(wo) && isConfirmed && !issueType) ? 'live_track' : 'reminder';
        setCopiedQuickLiveLink(false);
        setReminderLang(initLang);
        setReminderMode(initMode);
        setReminderText(initMode === 'live_track' ? buildLiveTrackMessage(wo, initLang) : buildReminderMessage(wo, initLang));
        const reqIso = parseFlexDate(wo.prices?.reminder_requested_date || wo.reschedule_requested_date).iso;
        const curIso = parseFlexDate(wo.start_date || wo.deadline_date).iso;
        setQuickRescheduleDate(reqIso || curIso || '');
        setReminderModalOrder(wo);
    };

    const executeSendReminder = async () => {
        if (!reminderModalOrder || !reminderText.trim() || sendingReminder) return;
        setSendingReminder(true);
        try {
            const isLiveMode = reminderMode === 'live_track';
            const res = await apiClient.post(`/admin/work-orders/${reminderModalOrder.id}/messages`, {
                message: reminderText.trim(),
                target_lang: 'none',
                is_reminder: !isLiveMode,
                reminder_lang: reminderLang
            });
            if (!isLiveMode) {
                setRemindedOrderIds(prev => new Set(prev).add(reminderModalOrder.id));
                setConfirmedOrderIds(prev => {
                    const next = new Set(prev);
                    next.delete(reminderModalOrder.id);
                    return next;
                });
                setUnconfirmedOrderIds(prev => new Set(prev).add(reminderModalOrder.id));
                if (res.data?.reminder_channels) {
                    setRemindedChannelsById(prev => ({ ...prev, [reminderModalOrder.id]: res.data.reminder_channels }));
                }
            }
            showToast(
                isLiveMode
                    ? t('planning.live_track_sent_success', 'Lien de suivi en direct envoyé au client !')
                    : t('planning.reminder_sent_success', 'Rappel envoyé au client par WhatsApp et Email !'),
                'success'
            );
            setReminderModalOrder(null);
        } catch (err) {
            console.error('Failed to send reminder:', err);
            showToast(
                err?.response?.data?.detail || t('planning.reminder_sent_error', 'Erreur lors de l\'envoi du rappel.'),
                'error'
            );
        } finally {
            setSendingReminder(false);
        }
    };

    const handleSendReminder = async () => {
        if (!reminderModalOrder || !reminderText.trim() || sendingReminder) return;
        if (reminderMode !== 'live_track') {
            const mm = getReminderDateMismatch(reminderModalOrder);
            if (mm.hasMismatch) {
                setDateMismatchGuard(mm);
                return;
            }
        }
        await executeSendReminder();
    };

    const handleRescheduleFromGuard = async (newDateIso) => {
        if (!reminderModalOrder || !newDateIso || reschedulingFromGuard) return;
        setReschedulingFromGuard(true);
        try {
            const targetTime = reminderModalOrder.start_time || '08:00';
            const res = await apiClient.put(`${apiBasePath}/${reminderModalOrder.id}`, {
                start_date: newDateIso,
                deadline_date: newDateIso,
                start_time: targetTime,
                send_notification: false,
            });
            const cleanedPrices = { ...(reminderModalOrder.prices || {}) };
            delete cleanedPrices.reminder_issue_type;
            delete cleanedPrices.reminder_issue_at;
            delete cleanedPrices.reminder_issue_message;
            delete cleanedPrices.reminder_requested_date;
            delete cleanedPrices.reminder_sent_at;
            delete cleanedPrices.reminder_confirmed_at;

            const updatedWo = {
                ...reminderModalOrder,
                ...(res?.data && typeof res.data === 'object' ? res.data : {}),
                start_date: newDateIso,
                deadline_date: newDateIso,
                start_time: targetTime,
                reschedule_requested: false,
                reschedule_requested_date: null,
                reminder_sent_at: null,
                reminder_confirmed_at: null,
                prices: res?.data?.prices || cleanedPrices,
            };

            setConfirmedOrderIds(prev => {
                const next = new Set(prev);
                next.delete(reminderModalOrder.id);
                return next;
            });
            setUnconfirmedOrderIds(prev => {
                const next = new Set(prev);
                next.delete(reminderModalOrder.id);
                return next;
            });
            setRemindedOrderIds(prev => {
                const next = new Set(prev);
                next.delete(reminderModalOrder.id);
                return next;
            });

            if (onOrderRescheduled) {
                onOrderRescheduled(reminderModalOrder.id, newDateIso, targetTime, false, undefined, res?.data);
            }

            setReminderModalOrder(updatedWo);
            setReminderMode('reminder');
            setReminderText(buildReminderMessage(updatedWo, reminderLang));
            setDateMismatchGuard(null);
            showToast(
                t('planning.date_mismatch_moved_success', 'Chantier déplacé ! Le message a été mis à jour avec la nouvelle date.'),
                'success'
            );
        } catch (err) {
            console.error('Failed to reschedule from mismatch guard:', err);
            showToast(
                err?.response?.data?.detail || t('common.error', 'Erreur lors de la mise à jour.'),
                'error'
            );
        } finally {
            setReschedulingFromGuard(false);
        }
    };

    const handleToggleReminderConfirm = async (wo, targetConfirmed) => {
        if (!wo || togglingConfirm) return;
        setTogglingConfirm(true);
        try {
            const res = await apiClient.post(`/admin/work-orders/${wo.id}/reminder-confirm`, {
                confirmed: targetConfirmed
            });
            if (targetConfirmed) {
                setConfirmedOrderIds(prev => new Set(prev).add(wo.id));
                setUnconfirmedOrderIds(prev => {
                    const next = new Set(prev);
                    next.delete(wo.id);
                    return next;
                });
                setRemindedOrderIds(prev => new Set(prev).add(wo.id));
            } else {
                setConfirmedOrderIds(prev => {
                    const next = new Set(prev);
                    next.delete(wo.id);
                    return next;
                });
                setUnconfirmedOrderIds(prev => new Set(prev).add(wo.id));
            }
            setReminderModalOrder(prev => prev ? {
                ...prev,
                reminder_sent_at: res.data?.reminder_sent_at,
                reminder_confirmed_at: res.data?.reminder_confirmed_at
            } : null);
            showToast(
                targetConfirmed
                    ? t('planning.marked_confirmed_toast', 'Chantier marqué comme confirmé par le client !')
                    : t('planning.unmarked_confirmed_toast', 'Confirmation annulée.'),
                'success'
            );
        } catch (err) {
            console.error('Failed to toggle confirmation:', err);
            showToast(t('common.error', 'Erreur lors de la mise à jour.'), 'error');
        } finally {
            setTogglingConfirm(false);
        }
    };
    
    const handleResizeStart = (e, wo) => {
        e.preventDefault();
        e.stopPropagation();
        
        if (e.pointerId) {
            try {
                e.currentTarget.setPointerCapture(e.pointerId);
            } catch (err) {}
        }
        
        const startX = e.clientX;
        const startDuration = wo.duration_days || 1;
        // Estimate the width of one day based on the card's current width and duration
        const cellWidth = e.currentTarget.parentElement.offsetWidth / startDuration;
        
        setResizingOrder({ id: wo.id, duration: startDuration });
        
        const handleMouseMove = (moveEvent) => {
            const dx = moveEvent.clientX - startX;
            const durationDelta = Math.round(dx / cellWidth);
            const newDuration = Math.max(1, startDuration + durationDelta);
            setResizingOrder({ id: wo.id, duration: newDuration });
        };
        
        const handleMouseUp = async (upEvent) => {
            document.removeEventListener('pointermove', handleMouseMove);
            document.removeEventListener('pointerup', handleMouseUp);
            document.removeEventListener('pointercancel', handleMouseUp);
            
            const dx = upEvent.clientX - startX;
            const durationDelta = Math.round(dx / cellWidth);
            const finalDuration = Math.max(1, startDuration + durationDelta);
            
            if (finalDuration !== startDuration) {
                try {
                    const res = await apiClient.put(`${apiBasePath}/${wo.id}`, { duration_days: finalDuration });
                    showToast(t('planning.duration_updated', 'La durée a été mise à jour avec succès'), 'success');
                    if (onOrderRescheduled) {
                        onOrderRescheduled(wo.id, wo.start_date || wo.deadline_date, wo.start_time || '08:00', false, finalDuration, res.data);
                    } else {
                        window.location.reload();
                    }
                } catch (err) {
                    console.error('Error updating duration:', err);
                }
            }
            setResizingOrder(null);
            if (upEvent.pointerId) {
                try {
                    upEvent.currentTarget.releasePointerCapture(upEvent.pointerId);
                } catch (err) {}
            }
        };
        
        document.addEventListener('pointermove', handleMouseMove, { passive: false });
        document.addEventListener('pointerup', handleMouseUp);
        document.addEventListener('pointercancel', handleMouseUp);
    };
    const containerRef = useRef(null);
    const { openDialog, showToast } = useUIStore();
    const { tenant } = useTenantStore();
    const navigate = useNavigate();
    const { t, i18n } = useTranslation();
    const [completing, setCompleting] = useState(null);

    const handleComplete = async (wo, e) => {
        e.stopPropagation();
        if (completing) return;

        const woDate = new Date(wo.start_date || wo.deadline_date);
        woDate.setHours(0, 0, 0, 0);
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        if (woDate > today) {
            showToast(t('planning.cannot_complete_future', 'Vous ne pouvez pas terminer un travail dans le futur.'), 'error');
            return;
        }

        setCompleting(wo.id);
        try {
            await apiClient.put(`${apiBasePath}/${wo.id}`, { status: 'completed' });
            if (onOrderComplete) onOrderComplete();
            else if (onOrderRescheduled) onOrderRescheduled();
            else window.location.reload();
        } catch (err) {
            console.error('Eroare finalizare:', err);
        } finally {
            setCompleting(null);
        }
    };
    const handleCompleteDay = async (day, e) => {
        e.stopPropagation();
        
        const dayObj = new Date(day);
        dayObj.setHours(0, 0, 0, 0);
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        if (dayObj > today) {
            showToast(t('planning.cannot_complete_future_day', 'Vous ne pouvez pas terminer des travaux dans le futur.'), 'error');
            return;
        }

        const dayStr = format(day, 'yyyy-MM-dd');
        const dayOrders = weeklyOrders.filter(wo => {
            const ds = (wo.start_date || wo.deadline_date || '').split('T')[0];
            return ds === dayStr && wo.status !== 'completed';
        });
        if (!dayOrders.length) return;
        setSyncing(true);
        try {
            await Promise.all(dayOrders.map(wo =>
                apiClient.put(`${apiBasePath}/${wo.id}`, { status: 'completed' })
            ));
            if (onOrderComplete) onOrderComplete();
            else if (onOrderRescheduled) onOrderRescheduled();
            else window.location.reload();
        } catch (err) {
            console.error('Eroare finalizare zi:', err);
        } finally {
            setSyncing(false);
        }
    };

    const handleUncomplete = async (wo, e) => {
        e.stopPropagation();
        if (wo?.is_invoiced) {
            showToast(t('planning.cannot_modify_invoiced', 'Impossible de modifier une commande déjà facturée.'), 'error');
            return;
        }
        openDialog({
            title: t('planning.reopen_order_title', 'Rouvrir ce chantier ?'),
            message: `${wo.client_name || wo.title || ''} — ${t('planning.reopen_order_confirm', 'Voulez-vous vraiment repasser ce chantier en statut Confirmé ?')}`,
            confirmLabel: t('common.confirm', 'Confirmer'),
            onConfirm: async () => {
                try {
                    await apiClient.put(`${apiBasePath}/${wo.id}`, { status: 'confirmed' });
                    if (onOrderComplete) onOrderComplete();
                    else if (onOrderRescheduled) onOrderRescheduled();
                    else window.location.reload();
                } catch (err) {
                    console.error('Eroare revenire status:', err);
                    showToast(err?.response?.data?.detail || t('common.error', 'Erreur'), 'error');
                }
            }
        });
    };

    const handleUnCompleteDay = async (day, e) => {
        e.stopPropagation();
        const dayStr = format(day, 'yyyy-MM-dd');
        const dayOrders = weeklyOrders.filter(wo => {
            const ds = (wo.start_date || wo.deadline_date || '').split('T')[0];
            return ds === dayStr && wo.status === 'completed' && !wo.is_invoiced;
        });
        if (!dayOrders.length) return;
        openDialog({
            title: t('planning.reopen_day_title', 'Rouvrir les chantiers du jour ?'),
            message: t('planning.reopen_day_confirm', 'Voulez-vous vraiment repasser {{count}} chantier(s) terminé(s) en statut Confirmé ?', { count: dayOrders.length }),
            confirmLabel: t('common.confirm', 'Confirmer'),
            onConfirm: async () => {
                setSyncing(true);
                try {
                    await Promise.all(dayOrders.map(wo =>
                        apiClient.put(`${apiBasePath}/${wo.id}`, { status: 'confirmed' })
                    ));
                    if (onOrderComplete) onOrderComplete();
                    else if (onOrderRescheduled) onOrderRescheduled();
                    else window.location.reload();
                } catch (err) {
                    console.error('Eroare revenire status zi:', err);
                } finally {
                    setSyncing(false);
                }
            }
        });
    };

    const handleDropHeldOrder = async (date, timeStr) => {
        if (!heldOrder) return;
        clearEdgeWeekNav();
        draggedWoRef.current = null;
        setIsDragging(false);
        setDraggedOrder(null);
        if (heldOrder.is_invoiced) {
            setHeldOrder(null);
            showToast(t('planning.cannot_move_invoiced', 'Impossible de déplacer une commande déjà facturée.'), 'error');
            return;
        }
        
        // --- PREVENT DROPPING IN THE PAST ---
        const dropDateObj = new Date(date);
        dropDateObj.setHours(0, 0, 0, 0);
        const todayObj = new Date();
        todayObj.setHours(0, 0, 0, 0);
        if (dropDateObj < todayObj) {
            showToast(t('planning.cannot_move_past', 'Vous ne pouvez pas déplacer un travail dans le passé.'), 'error');
            return;
        }

        const dateStr = format(date, 'yyyy-MM-dd');
        const oldDateStr = (heldOrder.start_date || heldOrder.deadline_date || '').split('T')[0];
        const isDayChanged = Boolean(oldDateStr && oldDateStr !== dateStr);

        if (isDayChanged) {
            const targetTimeStr = timeStr || '08:00';
            setPlanningTime(targetTimeStr);
            setPlanningNotify(false);
            setPendingReschedule({
                id: heldOrder.id,
                wo: heldOrder,
                old_date: oldDateStr,
                start_date: dateStr,
                deadline_date: dateStr,
                start_time: targetTimeStr,
                status: 'confirmed',
                isDayChanged: true,
                hadConfirmation: getOrderReminderState(heldOrder).isConfirmed,
                fromHeldOrder: true,
                instantSave: false
            });
            setHeldOrder(null);
            setIsSelectingForHolding(false);
            return;
        }

        setSyncing(true);
        try {
            const payload = {
                start_date: dateStr,
                deadline_date: dateStr,
                start_time: timeStr || '08:00',
                status: 'confirmed',
                send_notification: false
            };
            const res = await apiClient.put(`${apiBasePath}/${heldOrder.id}`, payload);
            const droppedId = heldOrder.id;
            setHeldOrder(null);
            setIsSelectingForHolding(false);
            if (onOrderRescheduled) onOrderRescheduled(droppedId, dateStr, timeStr || '08:00', false, undefined, res.data);
            else window.location.reload();
        } catch (error) {
            console.error('Error dropping held order:', error);
        } finally {
            setSyncing(false);
        }
    };


    const getLocale = () => {
        if (i18n.language?.startsWith('ro')) return ro;
        if (i18n.language?.startsWith('nl')) return nl;
        if (i18n.language?.startsWith('fr')) return fr;
        if (i18n.language?.startsWith('de')) return de;
        return enUS;
    };
    const dateLocale = getLocale();

    // Generate week days (Monday to Sunday, 7 or 14 days in Ultra-Wide / Full Screen) - MEMOIZED
    const ULTRA_WIDE_QUERY = '(min-width: 2480px), (min-width: 2350px) and (min-aspect-ratio: 25/10)';
    const [isUltraWideViewport, setIsUltraWideViewport] = useState(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return false;
        return window.matchMedia(ULTRA_WIDE_QUERY).matches;
    });
    const [isBrowserFullscreen, setIsBrowserFullscreen] = useState(() => {
        if (typeof document === 'undefined') return false;
        return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    });
    const [calendarWeeksPref, setCalendarWeeksPref] = useState(null); // null = auto (2 on full/5K, 1 on normal), or manual 1 | 2

    useEffect(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return;
        const mq = window.matchMedia(ULTRA_WIDE_QUERY);
        const updateMatch = () => setIsUltraWideViewport(mq.matches);
        updateMatch();
        mq.addEventListener('change', updateMatch);
        const handleJumpDate = (e) => {
            if (e?.detail?.date) {
                setCurrentDate(new Date(e.detail.date));
            }
        };
        window.addEventListener('jump-to-calendar-date', handleJumpDate);
        return () => {
            mq.removeEventListener('change', updateMatch);
            window.removeEventListener('jump-to-calendar-date', handleJumpDate);
        };
    }, []);

    useEffect(() => {
        const syncFs = () => {
            const fsActive = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
            setIsBrowserFullscreen(fsActive);
        };
        document.addEventListener('fullscreenchange', syncFs);
        document.addEventListener('webkitfullscreenchange', syncFs);
        return () => {
            document.removeEventListener('fullscreenchange', syncFs);
            document.removeEventListener('webkitfullscreenchange', syncFs);
        };
    }, []);

    const showTwoWeeks = calendarWeeksPref !== null
        ? calendarWeeksPref === 2
        : Boolean(isUltraWideViewport || isCalendarFull || isBrowserFullscreen);
    const numDays = showTwoWeeks ? 14 : 7;
    const gridColsTemplate = showTwoWeeks
        ? '1fr 1fr 1fr 1fr 1fr 1fr 0.6fr 1fr 1fr 1fr 1fr 1fr 1fr 0.6fr'
        : '1fr 1fr 1fr 1fr 1fr 1fr 0.6fr';

    const weekStart = useMemo(() => startOfWeek(currentDate, { weekStartsOn: 1 }), [currentDate]);
    const weekDays = useMemo(() => Array.from({ length: numDays }).map((_, i) => addDays(weekStart, i)), [weekStart, numDays]);

    const isCurrentWeek = isSameWeek(currentDate, new Date(), { weekStartsOn: 1 });
    const weekEnd = addDays(weekStart, numDays - 1);
    const weekLabel = (isCurrentWeek && !showTwoWeeks)
        ? t('admin_overview.current_week_short', 'Săpt. curentă') 
        : `${format(weekStart, 'dd MMM', { locale: dateLocale })} - ${format(weekEnd, 'dd MMM', { locale: dateLocale })}`;

    // Filter work orders that fall in this week
    const weekDayStrings = useMemo(() => weekDays.map(d => format(d, 'yyyy-MM-dd')), [weekDays]);

    // GPS live site arrival / departure presence — strictly for TODAY (Europe/Brussels), 0 calls on other weeks
    const [todayPresence, setTodayPresence] = useState({});
    const [truckSchedule, setTruckSchedule] = useState(DEFAULT_TRUCK_SCHEDULE);

    useEffect(() => {
        if (isPartner) return;
        let cancelled = false;
        apiClient.get('/admin/gps-presence-settings')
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
    }, [isPartner, apiClient]);
    const isTodayInView = useMemo(() => {
        const todayStr = format(new Date(), 'yyyy-MM-dd');
        return weekDayStrings.includes(todayStr);
    }, [weekDayStrings]);

    const hasAnyEnRouteToday = useMemo(
        () => Object.values(todayPresence || {}).some(p => p?.state === 'en_route'),
        [todayPresence]
    );

    useEffect(() => {
        if (isPartner || !isTodayInView) return;
        let cancelled = false;
        const loadPresence = async () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            try {
                const res = await apiClient.get('/admin/work-orders/today-presence');
                if (!cancelled && res?.data?.presence) {
                    setTodayPresence(res.data.presence);
                }
            } catch (_) {}
        };
        loadPresence();
        // Adaptive polling: 15s ONLY while a truck is actively driving en_route; 45s otherwise (0 calls when tab hidden or other weeks)
        const intervalMs = hasAnyEnRouteToday ? 15000 : 45000;
        const timer = setInterval(loadPresence, intervalMs);
        const onVisible = () => {
            if (document.visibilityState === 'visible') loadPresence();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            cancelled = true;
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [isPartner, isTodayInView, apiClient, hasAnyEnRouteToday]);

    // Filter work orders that fall in this week - highly optimized string matching + dedup
    const weeklyOrders = useMemo(() => {
        const seen = new Set();
        const result = workOrders.map(wo => {
            if (pendingReschedule && String(wo.id) === String(pendingReschedule.id)) {
                console.log(`[weeklyOrders] Overriding date for ${wo.id} to ${pendingReschedule.start_date}`);
                return {
                    ...wo,
                    start_date: pendingReschedule.start_date,
                    start_time: planningTime || pendingReschedule.start_time
                };
            }
            return wo;
        }).filter(wo => {
            if (seen.has(wo.id)) return false;
            seen.add(wo.id);
            const dateStr = wo.start_date || wo.deadline_date;
            if (!dateStr) return false;
            const ds = dateStr.split('T')[0];
            return weekDayStrings.includes(ds);
        });
        return result;
    }, [workOrders, weekDayStrings, pendingReschedule, planningTime]);

    // O(N) grouping by date to prevent O(N * 7) filtering during render
    const ordersByDateStr = useMemo(() => {
        const dict = {};
        weeklyOrders.forEach(wo => {
            const ds = (wo.start_date || wo.deadline_date || '').split('T')[0];
            if (!ds) return;
            if (!dict[ds]) dict[ds] = [];
            dict[ds].push(wo);
        });
        return dict;
    }, [weeklyOrders]);

    // Pre-sort orders to prevent re-sorting on every render frame (time, then team name for deterministic grouping)
    const sortedWeeklyOrders = useMemo(() => {
        return [...weeklyOrders].sort((a, b) => {
            const tA = a.start_time ? String(a.start_time) : '07:00';
            const tB = b.start_time ? String(b.start_time) : '07:00';
            const cmp = tA.localeCompare(tB);
            if (cmp !== 0) return cmp;
            const teamA = String(a.assigned_team_name || a.team?.name || 'zzz');
            const teamB = String(b.assigned_team_name || b.team?.name || 'zzz');
            return teamA.localeCompare(teamB);
        });
    }, [weeklyOrders]);

    // Calculate sequential index of orders for a team on a specific day
    const teamDailyOrderIndices = useMemo(() => {
        const counters = {}; // key: `${team_id}_${dateStr}`, value: counter
        const indices = {};  // key: `wo.id`, value: index (0 = first)
        
        // We need a fully sorted array by Date THEN Time to process sequentially
        const fullySorted = [...weeklyOrders].sort((a, b) => {
            const dA = (a.start_date || a.deadline_date || '').split('T')[0];
            const dB = (b.start_date || b.deadline_date || '').split('T')[0];
            if (dA !== dB) return dA.localeCompare(dB);
            
            const tA = a.start_time ? String(a.start_time) : '07:00';
            const tB = b.start_time ? String(b.start_time) : '07:00';
            return tA.localeCompare(tB);
        });
        
        fullySorted.forEach(wo => {
            const dateStr = (wo.start_date || wo.deadline_date || '').split('T')[0];
            const teamId = wo.assigned_team_id || 'unassigned';
            const key = `${teamId}_${dateStr}`;
            
            if (counters[key] === undefined) counters[key] = 0;
            indices[wo.id] = counters[key];
            counters[key]++;
        });
        
        return indices;
    }, [weeklyOrders]);

    // Precompute calibrated work + drive duration estimates & configurable truck legal window status per order
    const orderDurationEstimates = useMemo(() => {
        const groups = {};
        const result = {};

        weeklyOrders.forEach(wo => {
            if (!wo || wo.status === 'cancelled' || wo.status === 'deleted') return;
            const dateStr = (wo.start_date || wo.deadline_date || '').split('T')[0];
            if (!dateStr) return;
            if (!wo.assigned_team_id) {
                const single = estimateSingleOrderDuration(wo, { schedule: truckSchedule });
                if (single.workMinutes > 0) {
                    result[String(wo.id)] = {
                        ...single,
                        cardTotalMinutes: single.totalMinutes,
                        jobCount: 1,
                        teamTotalMinutes: single.totalMinutes,
                        estimatedEndClock: null,
                    };
                }
                return;
            }
            const key = `${wo.assigned_team_id}_${dateStr}`;
            if (!groups[key]) groups[key] = [];
            groups[key].push(wo);
        });

        Object.values(groups).forEach(teamDayOrders => {
            const sched = evaluateTeamDaySchedule(teamDayOrders, { schedule: truckSchedule });
            Object.entries(sched.byOrderId).forEach(([id, info]) => {
                result[id] = info;
            });
        });

        return result;
    }, [weeklyOrders, truckSchedule]);

    const [bases, setBases] = useState([]);
    const extractSegCity = (label) => {
        if (!label) return '';
        const trimmed = String(label).trim();
        if (/^(baza|base|dépôt|depot)$/i.test(trimmed)) return trimmed;
        const afterDash = trimmed.includes(' - ') ? trimmed.split(' - ').slice(1).join(' - ') : trimmed;
        const city = formatAddressCityFirst(afterDash);
        return city || trimmed;
    };

    const getDistanceInfoForOrder = (wo) => {
        // REGULĂ STRICTĂ: Totul se citește din baza de date
        const rawDist = wo.route_distance_km || (wo.prices?.distance_km ? parseFloat(wo.prices.distance_km) * 2 : 0);
        const segs = Array.isArray(wo.route_segments) ? wo.route_segments : [];
        if ((!rawDist || rawDist === 0) && segs.length === 0) return null;

        const orderIndex = teamDailyOrderIndices[wo.id] || 0;
        const isLeg = orderIndex > 0;

        // Build detailed hover tooltip from saved route_segments (e.g. "Namur → Perwez: 21 km · Baza: 55 km")
        let tooltip = '';
        if (segs.length > 0) {
            const parts = segs
                .filter(s => s && parseFloat(s.km) > 0)
                .map(s => {
                    const fromC = extractSegCity(s.from);
                    const toC = extractSegCity(s.to);
                    const kmR = Math.round(parseFloat(s.km));
                    if (/^(baza|base|dépôt|depot)$/i.test(toC)) {
                        return `${toC}: ${kmR} km`;
                    }
                    return `${fromC} → ${toC}: ${kmR} km`;
                });
            tooltip = parts.join(' · ');
        }

        // For 2nd+ job of the same team on the same day, show ONLY the leg distance from previous job -> this job
        if (isLeg && segs.length > 0) {
            const legSeg = segs.find(s => s && parseFloat(s.km) > 0 && !/^(baza|base|dépôt|depot)$/i.test(String(s.to || '').trim())) || segs[0];
            const legKm = parseFloat(legSeg?.km) || 0;
            if (legKm > 0) {
                return {
                    text: `+ ${Math.round(legKm)} km`,
                    tooltip: tooltip || undefined,
                };
            }
        }

        const dist = Math.round(rawDist || segs.reduce((acc, s) => acc + (parseFloat(s?.km) || 0), 0));
        if (!dist) return null;
        return {
            text: isLeg ? `+ ${dist} km` : `${dist} km`,
            tooltip: tooltip || undefined,
        };
    };


    const clearEdgeWeekNav = useCallback(() => {
        if (edgeNavTimerRef.current) {
            clearTimeout(edgeNavTimerRef.current);
            edgeNavTimerRef.current = null;
        }
        setDragEdgeHover(null);
    }, []);

    const navigateWeek = (dir) => {
        setCurrentDate(prev => startOfWeek(addDays(prev, dir * 7), { weekStartsOn: 1 }));
        if (containerRef.current) {
            containerRef.current.scrollLeft = 0;
        }
    };

    const startEdgeWeekNav = useCallback((dir) => {
        setDragEdgeHover(dir);
        if (edgeNavTimerRef.current) return;
        edgeNavTimerRef.current = setTimeout(() => {
            edgeNavTimerRef.current = null;
            // Park in heldOrder as safety net in case browser cancels drag when source card unmounts
            if (draggedWoRef.current) {
                setHeldOrder(draggedWoRef.current);
            }
            navigateWeek(dir);
        }, 450);
    }, []);

    useEffect(() => {
        const handleGlobalDragEnd = () => {
            clearEdgeWeekNav();
            setIsDragging(false);
            setDraggedOrder(null);
        };
        window.addEventListener('dragend', handleGlobalDragEnd);
        return () => {
            window.removeEventListener('dragend', handleGlobalDragEnd);
            if (edgeNavTimerRef.current) clearTimeout(edgeNavTimerRef.current);
        };
    }, [clearEdgeWeekNav]);

    const totalsPerDay = useMemo(() => {
        const teamMap = {};
        (teams || []).forEach(tm => {
            teamMap[String(tm.id)] = {
                name: String(tm.name || '').replace(/^echip[aă]\s*/i, '').trim() || tm.name || '',
                fullName: tm.name || '',
                isGrue: /grue/i.test(String(tm.name || '')),
                capacity: Number(tm.sand_capacity_tons) > 0 ? Number(tm.sand_capacity_tons) : 18.0,
                color: tm.color || '#dc2626',
            };
        });
        const map = {};
        weeklyOrders.forEach(wo => {
            const dateStr = wo.start_date || wo.deadline_date;
            if (!dateStr) return;
            if (wo.status === 'cancelled' || wo.status === 'deleted') return;
            try {
                const datePart = dateStr.split('T')[0];
                if (!map[datePart]) map[datePart] = { sand: 0, surface: 0, byTeam: {}, grueOverloads: [] };
                
                const orderSandT = calculateOrderSand(wo);
                map[datePart].sand += orderSandT;
                
                const finalVols = Array.isArray(wo.volumes) ? wo.volumes : [];
                const sumVol = finalVols.reduce((sum, v) => sum + (parseFloat(v.quantity) || 0), 0);
                const fallbackSurf = parseFloat(wo.surface_area) || parseFloat(wo.surface) || parseFloat(wo.surface_m2) || 0;
                map[datePart].surface += sumVol > 0 ? sumVol : fallbackSurf;

                if (orderSandT > 0 && wo.assigned_team_id) {
                    const tid = String(wo.assigned_team_id);
                    const tMeta = teamMap[tid];
                    if (tMeta && !tMeta.isGrue) {
                        if (!map[datePart].byTeam[tid]) {
                            map[datePart].byTeam[tid] = {
                                id: tid,
                                name: tMeta.name,
                                fullName: tMeta.fullName,
                                capacity: tMeta.capacity,
                                color: tMeta.color,
                                sand: 0,
                            };
                        }
                        map[datePart].byTeam[tid].sand += orderSandT;
                    }
                }
            } catch (e) {}
        });
        Object.values(map).forEach(entry => {
            entry.grueOverloads = Object.values(entry.byTeam)
                .filter(tb => tb.sand > tb.capacity + 0.1)
                .map(tb => ({
                    ...tb,
                    sand: Number(tb.sand.toFixed(1)),
                    deficit: Number((tb.sand - tb.capacity).toFixed(1)),
                }))
                .sort((a, b) => b.deficit - a.deficit);
        });
        return map;
    }, [weeklyOrders, teams]);

    const { dynamicStartHour, dynamicEndHour, minOrderHour } = useMemo(() => {
        if (!weeklyOrders || weeklyOrders.length === 0) {
            return { dynamicStartHour: 7, dynamicEndHour: 18, minOrderHour: 8 };
        }
        let minH = 23;
        let maxH = 0;
        weeklyOrders.forEach(wo => {
            if (deletedIds.has(wo.id)) return;
            const tStr = wo.start_time ? String(wo.start_time) : '08:00';
            const [h] = tStr.split(':').map(Number);
            if (!isNaN(h)) {
                if (h < minH) minH = h;
                if (h > maxH) maxH = h;
            }
        });
        if (minH > maxH) {
            return { dynamicStartHour: 7, dynamicEndHour: 18, minOrderHour: 8 };
        }
        // 1 oră liberă în sus față de prima lucrare existentă (ex: 08:00 -> începe la 07:00)
        const startH = Math.max(6, minH - 1);
        // Cel puțin până la 17:00 (endH=18) și întotdeauna minim 2 ore libere sub ultima lucrare (până la 21:00)
        const endH = Math.min(22, Math.max(18, maxH + 3));
        return { dynamicStartHour: startH, dynamicEndHour: endH, minOrderHour: minH };
    }, [weeklyOrders, deletedIds]);

    const END_HOUR = dynamicEndHour;

    const getGridRowFromTime = (timeStr) => {
        if (!timeStr || typeof timeStr !== 'string') return 2;
        const [hours] = timeStr.split(':').map(Number);
        if (isNaN(hours)) return 2;
        const row = hours - dynamicStartHour + 1;
        const finalRow = Math.max(1, row);
        return isNaN(finalRow) ? 2 : finalRow;
    };

    // Vertical-only stacking layout: NEVER place 2 orders side-by-side in the same slot (each card keeps 100% column width)
    const { renderableOrders, totalGridRows } = useMemo(() => {
        const occupied = {}; // dayIndex -> Set(rowStart)
        const placed = [];
        let maxRowUsed = 0;

        sortedWeeklyOrders.forEach(wo => {
            if (deletedIds.has(wo.id)) return;
            const dateStr = wo.start_date || wo.deadline_date;
            if (!dateStr) return;
            try {
                const datePart = dateStr.split('T')[0];
                const [year, month, day] = datePart.split('-').map(Number);
                const woDate = new Date(year, month - 1, day, 12, 0, 0);
                const dayIndex = weekDays.findIndex(d => isSameDay(d, woDate));
                if (dayIndex === -1) return;

                const currentDuration = resizingOrder?.id === wo.id ? resizingOrder.duration : (wo.duration_days || 1);
                const spanDays = Math.max(1, Math.min(currentDuration, numDays - dayIndex));

                let rowStart = getGridRowFromTime(wo.start_time);
                const isRowFree = (r) => {
                    for (let d = dayIndex; d < dayIndex + spanDays; d++) {
                        if (occupied[d] && occupied[d].has(r)) return false;
                    }
                    return true;
                };
                while (!isRowFree(rowStart)) {
                    rowStart += 1;
                }
                for (let d = dayIndex; d < dayIndex + spanDays; d++) {
                    if (!occupied[d]) occupied[d] = new Set();
                    occupied[d].add(rowStart);
                }
                if (rowStart > maxRowUsed) maxRowUsed = rowStart;
                placed.push({ ...wo, dayIndex, rowStart });
            } catch (e) {}
        });

        const baseRows = END_HOUR - dynamicStartHour;
        return {
            renderableOrders: placed,
            totalGridRows: Math.max(baseRows, maxRowUsed + 1),
        };
    }, [sortedWeeklyOrders, deletedIds, weekDays, numDays, resizingOrder, dynamicStartHour, END_HOUR]);

    const lastResetScrollWeekRef = useRef(null);
    useEffect(() => {
        const weekKey = format(weekStart, 'yyyy-MM-dd');
        if (lastResetScrollWeekRef.current && lastResetScrollWeekRef.current !== weekKey) {
            if (containerRef.current) {
                containerRef.current.scrollLeft = 0;
            }
        }
        lastResetScrollWeekRef.current = weekKey;
    }, [weekStart]);

    const lastAutoScrolledWeekRef = useRef(null);

    useEffect(() => {
        const weekKey = format(weekStart, 'yyyy-MM-dd');
        if (!containerRef.current) return;
        const hasOrders = weeklyOrders && weeklyOrders.some(wo => !deletedIds.has(wo.id));
        if (!hasOrders) return;
        // Auto-scroll ONLY once per viewed week and ONLY if user hasn't scrolled yet (NEVER overwrite user's scroll position!)
        if (lastAutoScrolledWeekRef.current === weekKey) return;
        lastAutoScrolledWeekRef.current = weekKey;
        const hasTopBufferRow = minOrderHour > dynamicStartHour;
        if (hasTopBufferRow && containerRef.current.scrollTop === 0) {
            containerRef.current.scrollTop = 136;
        }
        setShowScrollHint(false);
    }, [weekStart, weeklyOrders, dynamicStartHour, minOrderHour, deletedIds]);

    const [swipeDir, setSwipeDir] = useState(0);
    const [swipePhase, setSwipePhase] = useState('idle');
    const [showPreloader, setShowPreloader] = useState(false);
    const touchMetaRef = useRef(null);
    const preloaderTimerRef = useRef(null);

    const onTouchStart = (e) => {
        if (!e.targetTouches || e.targetTouches.length !== 1) {
            touchMetaRef.current = null;
            return;
        }
        const t = e.targetTouches[0];
        const gridEl = containerRef.current;
        const onHeader = Boolean(e.target?.closest?.('[data-calendar-header="true"]'));
        const scrollLeft = gridEl ? gridEl.scrollLeft : 0;
        const maxScrollLeft = gridEl ? Math.max(0, gridEl.scrollWidth - gridEl.clientWidth) : 0;
        touchMetaRef.current = {
            startX: t.clientX,
            startY: t.clientY,
            lastX: t.clientX,
            lastY: t.clientY,
            startTime: Date.now(),
            onHeader,
            edgeLeft: scrollLeft <= 2,
            edgeRight: maxScrollLeft <= 2 || scrollLeft >= maxScrollLeft - 2,
        };
    };

    const onTouchMove = (e) => {
        if (!touchMetaRef.current || !e.targetTouches || e.targetTouches.length !== 1) return;
        const t = e.targetTouches[0];
        touchMetaRef.current.lastX = t.clientX;
        touchMetaRef.current.lastY = t.clientY;
    };

    const onTouchEndEvent = () => {
        const meta = touchMetaRef.current;
        touchMetaRef.current = null;
        if (!meta) return;

        const distanceX = meta.startX - meta.lastX;
        const distanceY = meta.startY - meta.lastY;
        const durationMs = Date.now() - meta.startTime;

        if (Math.abs(distanceX) > 10 || Math.abs(distanceY) > 10) {
            lastSwipeTime.current = Date.now();
        }

        // Intentional long horizontal swipe only (>= 120px, >= 180ms, strictly horizontal 1.8x)
        // AND either started on the calendar header bar OR already at the horizontal scroll edge
        const direction = distanceX > 0 ? 1 : -1;
        const atMatchingEdge = meta.onHeader || (direction === 1 ? meta.edgeRight : meta.edgeLeft);
        if (
            atMatchingEdge &&
            durationMs >= 180 &&
            Math.abs(distanceX) >= 120 &&
            Math.abs(distanceX) > Math.abs(distanceY) * 1.8
        ) {
            if (preloaderTimerRef.current) clearTimeout(preloaderTimerRef.current);
            setShowPreloader(true);
            preloaderTimerRef.current = setTimeout(() => setShowPreloader(false), 1500);
            setSwipeDir(direction);
            setSwipePhase('exit');
            setTimeout(() => {
                navigateWeek(direction);
                setSwipePhase('enter');
                requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                        setSwipePhase('idle');
                        setSwipeDir(0);
                    });
                });
            }, 220);
        }
    };

    const calendarSwipeRef = useRef(null);

    return (
        <>
            {/* MOBILE VIEW - COMPLETELY UNRESTRICTED (Apple Rounded Cards, Protected from Accidental Drag + 4-State WhatsApp Rappel) */}
            <div className="block md:hidden w-full min-h-[calc(100dvh-110px)] bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-xs overflow-x-hidden touch-pan-y select-none">
                <MobileAgenda 
                    orders={weeklyOrders}
                    isPartner={isPartner}
                    getOrderReminderState={getOrderReminderState}
                    onOpenReminderModal={handleOpenReminderModal}
                    todayPresence={todayPresence}
                    orderDurationEstimates={orderDurationEstimates}
                    onOrderClick={(wo) => {
                        if (isSelectingForHolding) {
                            const dateStr = wo.start_date || wo.deadline_date;
                            const parsedDate = dateStr ? new Date(dateStr.split('T')[0]) : null;
                            let isPast = false;
                            if (parsedDate) {
                                const dropDateObj = new Date(parsedDate);
                                dropDateObj.setHours(0, 0, 0, 0);
                                const todayObj = new Date();
                                todayObj.setHours(0, 0, 0, 0);
                                isPast = dropDateObj < todayObj;
                            }
                            if (isPast) {
                                showToast(t('planning.cannot_move_past', 'Vous ne pouvez pas déplacer un travail depuis le passé.'), 'error');
                                return;
                            }
                            setHeldOrder(wo);
                            setIsSelectingForHolding(false);
                            return;
                        }
                        if (onOrderClick) onOrderClick(wo);
                        else navigate(`/admin/work-orders/${wo.id}`, { state: { from: '/admin/planning' } });
                    }}
                    currentDate={currentDate}
                    setCurrentDate={setCurrentDate}
                />
            </div>
            
            <div 
                ref={calendarSwipeRef}
                className={`hidden md:flex bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-lg overflow-hidden flex-col relative ${isCalendarFull ? 'h-full' : 'h-[calc(100dvh-104px)] min-h-[540px]'}`}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEndEvent}
            >
                {/* Header — Fixed 56px height matching DEVIS EN ATTENTE header with Apple Specular Glass finish */}
            <div
                data-calendar-header="true"
                className="apple-header-glass px-4 h-[56px] shrink-0 flex flex-col justify-center border-b border-white/20"
                style={{ backgroundColor: tenant?.primary_color || '#2563eb' }}
            >
                {/* Top Row: Date, Teams, and Controls */}
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-4">
                        <div className="flex items-center gap-2">
                            <CalendarIcon className="w-5 h-5 text-white" />
                            <h2 className="text-lg font-black text-white capitalize tracking-tight">
                                {format(currentDate, 'MMMM yyyy', { locale: dateLocale })}
                            </h2>
                        </div>
                        
                        {/* Echipe mutată aici, lângă lună */}
                        {isCalendarFull && teams && teams.length > 0 && (
                            <div className="flex items-center gap-2 shrink-0 ml-4 hidden md:flex">
                                <span className="text-[10px] font-black text-white/70 uppercase tracking-wider shrink-0 mr-1 flex items-center gap-1" title={t('admin_overview.trucks_teams', 'Équipes')}>
                                    <Truck className="w-4 h-4"/>
                                </span>
                                <div className="flex gap-2 items-center">
                                    {teams.map(team => (
                                        <div 
                                            key={team.id}
                                            draggable
                                            onDragStart={(e) => {
                                                e.dataTransfer.setData("type", "team")
                                                e.dataTransfer.setData("id", String(team.id))
                                            }}
                                            className="px-3 py-1.5 rounded-lg shadow-sm text-xs font-bold cursor-grab active:cursor-grabbing hover:scale-105 transition-transform whitespace-nowrap flex items-center gap-1.5"
                                            style={{ backgroundColor: team.color || '#3b82f6', color: 'white' }}
                                        >
                                            <Truck className="w-3 h-3 shrink-0" />
                                            {team.name.replace(/^echipa\s*/i, '')}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                    
                    <div className="flex items-center gap-2.5">
                        {/* Holding Area (Moved to the right as requested) */}
                        <div 
                            className={`flex items-center justify-center ${heldOrder ? 'w-auto px-3.5' : 'w-9'} h-9 rounded-full border border-dashed ${isSelectingForHolding ? 'border-yellow-300 bg-yellow-400/25 shadow-[0_0_15px_rgba(250,204,21,0.5)] animate-pulse' : heldOrder ? 'border-white bg-white/25 shadow-[0_0_15px_rgba(255,255,255,0.3)]' : 'border-white/40 hover:border-white/80 bg-white/15 hover:bg-white/25'} transition-all cursor-pointer relative shrink-0`}
                            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }}
                            onDrop={(e) => {
                                e.preventDefault();
                                clearEdgeWeekNav();
                                const draggedWoId = e.dataTransfer.getData("text/plain") || (draggedWoRef.current ? String(draggedWoRef.current.id) : "");
                                if (draggedWoId) {
                                    const draggedWo = workOrders.find(o => String(o.id) === draggedWoId) || (draggedWoRef.current && String(draggedWoRef.current.id) === draggedWoId ? draggedWoRef.current : null);
                                    if (draggedWo) setHeldOrder(draggedWo);
                                }
                            }}
                            draggable={!!heldOrder}
                            onDragStart={(e) => {
                                if (heldOrder) {
                                    draggedWoRef.current = heldOrder;
                                    e.dataTransfer.setData("text/plain", String(heldOrder.id));
                                    e.dataTransfer.setData("type", "workOrder");
                                    setIsDragging(true);
                                    setDraggedOrder(heldOrder.id);
                                }
                            }}
                            onDragEnd={(e) => {
                                clearEdgeWeekNav();
                                setIsDragging(false);
                                setDraggedOrder(null);
                                if (e.dataTransfer.dropEffect !== "none") {
                                    draggedWoRef.current = null;
                                    setTimeout(() => setHeldOrder(null), 500);
                                }
                            }}
                            onClick={() => {
                                if (heldOrder) {
                                    // Do nothing on container click if already holding. Let the X button clear it.
                                } else {
                                    setIsSelectingForHolding(!isSelectingForHolding);
                                }
                            }}
                            title={heldOrder ? t('planning.holding_area_active', 'Choisissez une date/heure dans le calendrier pour déplacer la commande') : t('planning.holding_area', 'Cliquez pour sélectionner une commande à déplacer vers une autre semaine, ou glissez-la ici')}
                        >
                            {isSelectingForHolding && !heldOrder && (
                                <div className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 bg-yellow-400 rounded-full animate-ping"></div>
                            )}
                            {heldOrder ? (
                                <div className="flex items-center gap-2 text-white text-xs font-bold">
                                    <Clock className="w-3.5 h-3.5 text-yellow-300 shrink-0" />
                                    <div className="flex flex-col text-left leading-none">
                                        <span className="truncate max-w-[110px] text-[11px]">{heldOrder.client_name || heldOrder.id.slice(0, 8)}</span>
                                        <span className="text-[8.5px] font-medium text-white/75">
                                            {heldOrder.start_date?.split('T')[0]} {heldOrder.start_time}
                                        </span>
                                    </div>
                                    <button 
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setHeldOrder(null);
                                            setIsSelectingForHolding(false);
                                        }}
                                        className="ml-1 p-1 hover:bg-white/20 rounded-full transition-colors"
                                        title={t('planning.holding_area_clear', 'Anulează')}
                                    >
                                        <X className="w-3 h-3" />
                                    </button>
                                </div>
                            ) : (
                                <Move className="w-4 h-4 text-white/90" />
                            )}
                        </div>

                        {/* 1 Week / 2 Weeks Toggle Pill */}
                        <div className="hidden md:flex items-center h-9 bg-white/15 rounded-full p-1 border border-white/25 shadow-xs">
                            <button
                                type="button"
                                onClick={() => setCalendarWeeksPref(1)}
                                className={`h-7 px-3 rounded-full text-xs font-extrabold transition-all flex items-center justify-center ${
                                    !showTwoWeeks
                                        ? 'bg-white shadow-xs'
                                        : 'text-white/85 hover:text-white'
                                }`}
                                style={!showTwoWeeks ? { color: tenant?.primary_color || '#2563eb' } : undefined}
                                title="Afficher 1 semaine (7 jours)"
                            >
                                {t('planning.one_week_short', '1 Sem.')}
                            </button>
                            <button
                                type="button"
                                onClick={() => setCalendarWeeksPref(2)}
                                className={`h-7 px-3 rounded-full text-xs font-extrabold transition-all flex items-center justify-center ${
                                    showTwoWeeks
                                        ? 'bg-white shadow-xs'
                                        : 'text-white/85 hover:text-white'
                                }`}
                                style={showTwoWeeks ? { color: tenant?.primary_color || '#2563eb' } : undefined}
                                title={t('planning.two_weeks_tooltip', 'Afficher 2 semaines (14 jours)')}
                            >
                                {t('planning.two_weeks_short', '2 Sem.')}
                            </button>
                        </div>

                        {toggleCalendarFullscreen && (
                            <button 
                                onClick={toggleCalendarFullscreen} 
                                className={`w-9 h-9 rounded-full border transition-all flex items-center justify-center shadow-xs shrink-0 ${
                                    isCalendarFull
                                        ? 'bg-white border-white'
                                        : 'bg-white/15 hover:bg-white/25 text-white border-white/25'
                                }`}
                                style={isCalendarFull ? { color: tenant?.primary_color || '#2563eb' } : undefined}
                                title={isCalendarFull ? 'Ieși din Focus Calendar (ESC)' : 'Focus doar pe Calendarul de Planificare'}
                            >
                                {isCalendarFull
                                    ? <Shrink className="w-4 h-4 shrink-0" />
                                    : <Scan className="w-4 h-4 shrink-0" />
                                }
                            </button>
                        )}

                        <div className="flex items-center gap-1 h-9 bg-white/15 rounded-full px-1 border border-white/25 shadow-xs backdrop-blur-sm">
                            <button
                                onClick={() => navigateWeek(-1)}
                                onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "move"; startEdgeWeekNav(-1); }}
                                onDragLeave={clearEdgeWeekNav}
                                onDrop={(e) => { e.preventDefault(); clearEdgeWeekNav(); }}
                                className={`w-7 h-7 flex items-center justify-center rounded-full transition-all text-white ${dragEdgeHover === -1 ? 'bg-yellow-400 text-slate-900 scale-110 ring-2 ring-white' : 'hover:bg-white/20'}`}
                            >
                                <ChevronLeft className="w-4 h-4" />
                            </button>
                            <span className="px-2.5 text-xs font-bold text-white min-w-[105px] text-center whitespace-nowrap">{weekLabel}</span>
                            <button
                                onClick={() => navigateWeek(1)}
                                onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "move"; startEdgeWeekNav(1); }}
                                onDragLeave={clearEdgeWeekNav}
                                onDrop={(e) => { e.preventDefault(); clearEdgeWeekNav(); }}
                                className={`w-7 h-7 flex items-center justify-center rounded-full transition-all text-white ${dragEdgeHover === 1 ? 'bg-yellow-400 text-slate-900 scale-110 ring-2 ring-white' : 'hover:bg-white/20'}`}
                            >
                                <ChevronRight className="w-4 h-4" />
                            </button>
                        </div>
                    </div>
                </div>
            </div>


            {/* Calendar Swipe Animation Wrapper */}
            <div className="flex-1 min-h-0 relative overflow-hidden flex flex-col bg-slate-50 dark:bg-slate-950">
                {/* Cross-week drag edge drop zones — appear automatically while dragging a work order */}
                {isDragging && draggedWoRef.current && (
                    <>
                        <div
                            data-edge-nav="prev"
                            onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "move"; startEdgeWeekNav(-1); }}
                            onDragLeave={clearEdgeWeekNav}
                            onDrop={(e) => { e.preventDefault(); clearEdgeWeekNav(); }}
                            className={`absolute left-0 top-0 bottom-0 w-12 z-[70] flex items-center justify-center transition-all ${
                                dragEdgeHover === -1
                                    ? 'bg-sky-500/35 border-r-2 border-sky-500 text-sky-950 dark:text-white'
                                    : 'bg-sky-500/12 border-r border-dashed border-sky-400/70 text-sky-700 dark:text-sky-300'
                            }`}
                            title={t('planning.prev_week_drag', 'Glisser ici pour la semaine précédente')}
                        >
                            <div className="flex flex-col items-center gap-1 pointer-events-none">
                                <ChevronLeft className="w-6 h-6 animate-pulse" />
                                <span className="text-[9px] font-black uppercase tracking-wider [writing-mode:vertical-rl] rotate-180">
                                    {t('planning.prev_week_short', 'Sem. préc.')}
                                </span>
                            </div>
                        </div>
                        <div
                            data-edge-nav="next"
                            onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "move"; startEdgeWeekNav(1); }}
                            onDragLeave={clearEdgeWeekNav}
                            onDrop={(e) => { e.preventDefault(); clearEdgeWeekNav(); }}
                            className={`absolute right-0 top-0 bottom-0 w-12 z-[70] flex items-center justify-center transition-all ${
                                dragEdgeHover === 1
                                    ? 'bg-sky-500/35 border-l-2 border-sky-500 text-sky-950 dark:text-white'
                                    : 'bg-sky-500/12 border-l border-dashed border-sky-400/70 text-sky-700 dark:text-sky-300'
                            }`}
                            title={t('planning.next_week_drag', 'Glisser ici pour la semaine suivante')}
                        >
                            <div className="flex flex-col items-center gap-1 pointer-events-none">
                                <ChevronRight className="w-6 h-6 animate-pulse" />
                                <span className="text-[9px] font-black uppercase tracking-wider [writing-mode:vertical-rl]">
                                    {t('planning.next_week_short', 'Sem. suiv.')}
                                </span>
                            </div>
                        </div>
                    </>
                )}

                {/* Swipe Preloader — card glassmorphism fără fundal întunecat */}
                <div
                    className="absolute inset-0 z-50 flex items-center justify-center pointer-events-none"
                    style={{
                        opacity: showPreloader ? 1 : 0,
                        transition: 'opacity 0.3s ease',
                    }}
                >
                    {/* Card glassmorphism simplu */}
                    <div style={{
                        backdropFilter: 'blur(30px)',
                        WebkitBackdropFilter: 'blur(30px)',
                        background: 'rgba(255,255,255,0.22)',
                        border: '1.5px solid rgba(255,255,255,0.4)',
                        borderRadius: '32px',
                        padding: '24px',
                        boxShadow: '0 20px 60px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.3)',
                        transform: showPreloader ? 'scale(1)' : 'scale(0.6)',
                        transition: 'transform 0.35s cubic-bezier(0.34, 1.56, 0.64, 1)',
                    }}>
                        {tenant?.favicon_url ? (
                            <img
                                src={tenant.favicon_url.startsWith('http') ? tenant.favicon_url : `${typeof window !== 'undefined' ? window.location.origin : ''}${tenant.favicon_url}`}
                                alt="favicon"
                                style={{ width: 56, height: 56, objectFit: 'contain', borderRadius: 14, display: 'block' }}
                            />
                        ) : tenant?.logo_url ? (
                            <img
                                src={tenant.logo_url.startsWith('http') ? tenant.logo_url : `${typeof window !== 'undefined' ? window.location.origin : ''}${tenant.logo_url}`}
                                alt="logo"
                                style={{ width: 56, height: 56, objectFit: 'contain', borderRadius: 14, display: 'block' }}
                            />
                        ) : (
                            <CalendarIcon style={{ width: 44, height: 44, color: tenant?.primary_color || '#3b82f6' }} />
                        )}
                    </div>
                </div>

                <div 
                    className="flex-1 min-h-0 flex flex-col w-full relative z-10 overflow-hidden" 
                    style={{ 
                        transform: swipePhase === 'exit' 
                            ? `translateX(${swipeDir * -60}px)` 
                            : swipePhase === 'enter' 
                                ? `translateX(${swipeDir * 60}px)` 
                                : 'none',
                        opacity: swipePhase === 'exit' || swipePhase === 'enter' ? 0 : 1,
                        filter: swipePhase === 'exit' || swipePhase === 'enter' ? 'blur(2px)' : 'none',
                        transition: 'transform 0.22s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.22s ease, filter 0.22s ease',
                    }}
                >

            {/* Calendar Grid Container (Desktop) */}
            <div 
                ref={containerRef}
                className="flex-1 min-h-0 hidden md:flex relative overflow-auto overscroll-x-contain custom-scrollbar"
            >
                {/* Time Gutter */}
                <div className="w-11 flex-shrink-0 border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 sticky left-0 z-20">
                    <div className="h-14 border-b border-slate-200 dark:border-slate-800 sticky top-0 bg-slate-50 dark:bg-slate-900/80 z-20" />
                    {Array.from({ length: totalGridRows }).map((_, i) => (
                        <div key={i} className="h-[136px] border-b border-slate-200 dark:border-slate-800 flex items-start justify-center text-[12px] text-slate-700 dark:text-slate-300 font-extrabold pt-1.5 bg-slate-50/50 dark:bg-slate-900/50 tabular-nums">
                            {`${(i + dynamicStartHour).toString().padStart(2, '0')}:00`}
                        </div>
                    ))}
                </div>

                {/* Days Columns — generous minimum column width (~200px/day) so full client names fit comfortably */}
                <div className={`flex-1 ${showTwoWeeks ? 'min-w-[2400px]' : 'min-w-[1320px]'}`}>

                    {/* Header: Days */}
                    <div className="grid border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 sticky top-0 z-30" style={{ gridTemplateColumns: gridColsTemplate }}>
                        {weekDays.map((day, i) => {
                            const isToday = isSameDay(day, new Date());
                            const dayStr = format(day, 'yyyy-MM-dd');
                            const dailyTotals = totalsPerDay[dayStr] || { sand: 0, surface: 0, grueOverloads: [] };
                            const sandDisplay = dailyTotals.sand > 0 ? `${dailyTotals.sand.toFixed(1)}T` : '';
                            const surfDisplay = dailyTotals.surface > 0 ? `${dailyTotals.surface.toFixed(0)}m²` : '';
                            const grueOverloads = dailyTotals.grueOverloads || [];
                            const holidayInfo = PUBLIC_HOLIDAYS_BE.find(h => h.date === dayStr);

                            return (
                                <div
                                    key={i}
                                    className={`h-14 flex flex-col items-center justify-center ${i === 6 && showTwoWeeks ? 'border-r-2 border-r-blue-400/70 dark:border-r-blue-500/70' : 'border-r border-slate-200 dark:border-slate-800'} relative ${isToday ? 'bg-blue-50/50 dark:bg-blue-900/20' : (holidayInfo ? 'bg-red-50/50 dark:bg-red-900/10' : '')}`}
                                    onMouseEnter={() => setHoveredDay(i)}
                                    onMouseLeave={() => setHoveredDay(null)}
                                    onDoubleClick={(e) => handleUnCompleteDay(day, e)}
                                    title={holidayInfo ? holidayInfo.name : ''}
                                >
                                    <div className="flex items-center gap-1.5">
                                        <span className={`text-[11px] uppercase font-extrabold ${isToday ? 'text-blue-600 dark:text-blue-400' : (holidayInfo ? 'text-red-500' : 'text-slate-600 dark:text-slate-300')}`}>
                                            {format(day, 'EEE', { locale: dateLocale })}
                                        </span>
                                        <span className={`text-[15px] font-black leading-none tabular-nums ${isToday ? 'text-blue-600 dark:text-blue-400' : (holidayInfo ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-slate-100')}`}>
                                            {format(day, 'd')}
                                        </span>
                                        {grueOverloads.length > 0 && !holidayInfo && (
                                            <span
                                                title={grueOverloads.map(g => `${g.fullName}: ${g.sand} T / ${g.capacity} T (+${g.deficit} T)`).join(' · ')}
                                                className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-rose-500/12 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[9.5px] font-black tabular-nums whitespace-nowrap leading-none"
                                            >
                                                Grue +{grueOverloads[0].deficit}T{grueOverloads.length > 1 ? ` ·${grueOverloads.length}` : ''}
                                            </span>
                                        )}
                                    </div>
                                    {(dailyTotals.sand > 0 || dailyTotals.surface > 0) && !holidayInfo && (
                                        <div className="flex items-center gap-1.5 mt-0.5 tabular-nums">
                                            {dailyTotals.sand > 0 && (
                                                <span className="text-[11.5px] font-extrabold text-amber-600 dark:text-amber-400" title={t('admin_overview.total_sand_day', 'Total nisip estimat pentru această zi')}>
                                                    {sandDisplay}
                                                </span>
                                            )}
                                            {dailyTotals.sand > 0 && dailyTotals.surface > 0 && (
                                                <span className="text-[10px] text-slate-300">|</span>
                                            )}
                                            {dailyTotals.surface > 0 && (
                                                <span className="text-[11.5px] font-extrabold text-indigo-600 dark:text-indigo-400" title={t('admin_overview.total_surf_day', 'Total suprafață (m²) pentru această zi')}>
                                                    {surfDisplay}
                                                </span>
                                            )}
                                        </div>
                                    )}
                                    {holidayInfo && (
                                        <span className="text-[9px] font-bold text-red-500 uppercase tracking-tight mt-0.5 max-w-[90%] truncate">
                                            {t(`holidays.${holidayInfo.name.replace(/[^a-zA-Z]/g, '').toLowerCase()}`, holidayInfo.name)}
                                        </span>
                                    )}
                                    {hoveredDay === i && (() => {
                                        const dayOrders = ordersByDateStr[dayStr] || [];
                                        const allDone = dayOrders.length > 0 && dayOrders.every(wo => wo.status === 'completed');
                                        return (
                                            <button
                                                onClick={(e) => allDone ? handleUnCompleteDay(day, e) : handleCompleteDay(day, e)}
                                                className={`absolute top-1 right-1 w-5 h-5 flex items-center justify-center rounded-full text-white shadow-sm transition-colors ${allDone ? 'bg-emerald-600 hover:bg-slate-500' : 'bg-emerald-500 hover:bg-emerald-600'}`}
                                                title={allDone ? 'Anulează finalizare zi' : 'Finalizează toate comenzile din această zi'}
                                            >
                                                <CheckCircle2 className="w-3 h-3" />
                                            </button>
                                        );
                                    })()}
                                </div>
                            );
                        })}
                    </div>

                    {/* Events Grid */}
                    <div className="relative grid bg-slate-50/30 dark:bg-slate-900/30" style={{ gridTemplateColumns: gridColsTemplate, gridTemplateRows: `repeat(${totalGridRows}, minmax(136px, 136px))` }}>
                        {weeklyOrders.length === 0 && (
                            <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
                                <span className="text-slate-400 text-sm">{t('admin_overview.no_orders_week', 'Nicio comandă în această săptămână')}</span>
                            </div>
                        )}
                        
                        {/* Grid Lines acting as Drop Zones */}
                        {Array.from({ length: totalGridRows * numDays }).map((_, i) => {
                            const dayIndex = i % numDays;
                            const hourIndex = Math.floor(i / numDays);
                            const cellDayStr = format(weekDays[dayIndex], 'yyyy-MM-dd');
                            const isHoliday = PUBLIC_HOLIDAYS_BE.some(h => h.date === cellDayStr);
                            
                            return (
                                <div 
                                    key={i} 
                                    className={`group relative flex items-center justify-center ${dayIndex === 6 && showTwoWeeks ? 'border-r-2 border-r-blue-400/50 dark:border-r-blue-500/50' : 'border-r border-slate-200 dark:border-slate-800/60'} border-b border-slate-200 dark:border-slate-800/60 transition-colors cursor-pointer ${isHoliday ? 'bg-red-50 dark:bg-red-900/20' : ''} hover:bg-slate-100/50 dark:hover:bg-slate-800/50 ${isDragging ? 'hover:bg-blue-100/50 dark:hover:bg-blue-900/30' : ''}`}
                                    onClick={() => {
                                        if (Date.now() - lastSwipeTime.current < 400) return; // Prevent accidental click after scroll
                                        if (heldOrder) {
                                            handleDropHeldOrder(weekDays[dayIndex], `${(hourIndex + dynamicStartHour).toString().padStart(2, '0')}:00`);
                                            return;
                                        }
                                        if (!isDragging) {
                                            const targetDate = format(weekDays[dayIndex], "yyyy-MM-dd");
                                            const targetTime = `${(hourIndex + dynamicStartHour).toString().padStart(2, '0')}:00`;
                                            if (onEmptyCellClick) {
                                                onEmptyCellClick(targetDate, targetTime);
                                            } else {
                                                navigate(`/admin/work-orders/new?date=${targetDate}&time=${targetTime}`, { state: { from: '/admin/planning' } });
                                            }
                                        }
                                    }}
                                    onDragEnter={(e) => e.preventDefault()}
                                    onDragOver={(e) => {
                                        e.preventDefault();
                                        e.dataTransfer.dropEffect = "move";
                                    }}
                                    onDrop={async (e) => {
                                        e.preventDefault();
                                        clearEdgeWeekNav();
                                        const type = e.dataTransfer.getData("type") || (draggedWoRef.current ? "workOrder" : "");
                                        const targetDate = format(weekDays[dayIndex], "yyyy-MM-dd");
                                        const targetTime = `${(hourIndex + dynamicStartHour).toString().padStart(2, '0')}:00`;
                                        
                                        // --- PREVENT DROPPING IN THE PAST FOR WORK ORDERS ---
                                        if (type === "workOrder" || type === "quote") {
                                            const dropDateObj = new Date(weekDays[dayIndex]);
                                            dropDateObj.setHours(0, 0, 0, 0);
                                            const todayObj = new Date();
                                            todayObj.setHours(0, 0, 0, 0);
                                            
                                            if (dropDateObj < todayObj) {
                                                draggedWoRef.current = null;
                                                setIsDragging(false);
                                                setDraggedOrder(null);
                                                showToast(t('planning.cannot_move_past', 'Vous ne pouvez pas déplacer un travail dans le passé.'), 'error');
                                                return;
                                            }
                                        }

                                        if (type === "team") {
                                            const teamId = e.dataTransfer.getData("id");
                                            if (teamId && typeof onTeamDropOnEmpty === 'function') {
                                                onTeamDropOnEmpty(targetDate, targetTime, teamId);
                                            }
                                            return;
                                        }

                                        if (type === "client") {
                                            const clientId = e.dataTransfer.getData("id");
                                            const clientName = e.dataTransfer.getData("name");
                                            if (clientId && typeof onClientDropOnEmpty === 'function') {
                                                onClientDropOnEmpty(targetDate, targetTime, clientId, clientName);
                                            }
                                            return;
                                        }

                                        if (type === "quote") {
                                            const quoteId = e.dataTransfer.getData("id");
                                            if (!quoteId) return;
                                            setPlanningTime(targetTime);
                                            setPlanningNotify(false);
                                            setPendingReschedule({
                                                id: quoteId,
                                                start_date: targetDate,
                                                start_time: targetTime,
                                                status: 'planning'
                                            });
                                            return;
                                        }

                                        const woId = e.dataTransfer.getData("text/plain") || (draggedWoRef.current ? String(draggedWoRef.current.id) : "");
                                        if (!woId) return;

                                        const wo = workOrders.find(o => String(o.id) === woId) || (draggedWoRef.current && String(draggedWoRef.current.id) === woId ? draggedWoRef.current : null);
                                        if (!wo) return;
                                        draggedWoRef.current = null;
                                        setIsDragging(false);
                                        setDraggedOrder(null);
                                        setHeldOrder(null);
                                        if (wo.is_invoiced) {
                                            showToast(t('planning.cannot_move_invoiced', 'Impossible de déplacer une commande déjà facturée.'), 'error');
                                            return;
                                        }
                                        if (wo.start_date?.startsWith(targetDate) && wo.start_time === targetTime) return;

                                        const oldDateStr = (wo.start_date || wo.deadline_date || '').split('T')[0];
                                        const isDayChanged = Boolean(oldDateStr && oldDateStr !== targetDate);

                                        if (isDayChanged) {
                                            setPlanningTime(targetTime);
                                            setPlanningNotify(false);
                                            setPendingReschedule({
                                                id: woId,
                                                wo,
                                                old_date: oldDateStr,
                                                start_date: targetDate,
                                                start_time: targetTime,
                                                status: wo?.status === 'draft' ? 'planning' : undefined,
                                                isDayChanged: true,
                                                hadConfirmation: getOrderReminderState(wo).isConfirmed,
                                                instantSave: false
                                            });
                                            return;
                                        }

                                        setPendingReschedule({
                                            id: woId,
                                            start_date: targetDate,
                                            start_time: targetTime,
                                            status: wo?.status === 'draft' ? 'planning' : undefined,
                                            instantSave: true
                                        });

                                        try {
                                            const res = await apiClient.put(`${apiBasePath}/${woId}`, {
                                                start_date: targetDate,
                                                start_time: targetTime,
                                                send_notification: false,
                                                ...(wo?.status === 'draft' ? { status: 'planning' } : {})
                                            });
                                            if (onOrderRescheduled) {
                                                onOrderRescheduled(woId, targetDate, targetTime, false, undefined, res.data);
                                            }
                                        } catch (err) {
                                            console.error("Failed to instant save rescheduled order", err);
                                        } finally {
                                            setPendingReschedule(null);
                                        }
                                    }}
                                >
                                    <div className="opacity-0 group-hover:opacity-100 transition-opacity w-8 h-8 rounded-full flex items-center justify-center shadow-md pointer-events-none" style={{ backgroundColor: tenant?.primary_color || '#2563eb' }}>
                                        <Plus className="w-5 h-5 text-white" />
                                    </div>
                                </div>
                            );
                        })}

                        {/* Events overlay — 100% full column width, stacked vertically (never 2 cards side-by-side) */}
                        {renderableOrders.map(wo => {
                                const colorHex = wo.team?.color || wo.assigned_team_color || '#93c5fd';
                                
                                // Full day column width (never halved for side-by-side overlap)
                                const totalFr = showTwoWeeks ? 13.2 : 6.6;
                                const getColFr = (dIdx) => (dIdx % 7 === 6 ? 0.6 : 1);
                                let startFr = 0;
                                for (let i = 0; i < wo.dayIndex; i++) {
                                    startFr += getColFr(i);
                                }
                                const currentDuration = resizingOrder?.id === wo.id ? resizingOrder.duration : (wo.duration_days || 1);
                                const maxDurationVis = Math.min(currentDuration, numDays - wo.dayIndex);
                                
                                let spanFr = 0;
                                for (let i = 0; i < maxDurationVis; i++) {
                                    const dIdx = wo.dayIndex + i;
                                    spanFr += getColFr(dIdx);
                                }
                                
                                const baseLeftPercent = (startFr / totalFr) * 100;
                                const leftValue = `calc(${baseLeftPercent}% + 3px)`;
                                const widthValue = `calc(${(spanFr / totalFr) * 100}% - 6px)`;
                                
                                const isThisDragged = draggedOrder === wo.id;
                                const isCompleted = wo.status === 'completed';
                                
                                // --- PREVENT DRAGGING & WHATSAPP REMINDERS ON PAST ORDERS ---
                                const woDateStrOnly = (wo.start_date || wo.deadline_date || '').split('T')[0];
                                const todayStrOnly = format(new Date(), 'yyyy-MM-dd');
                                const isPast = Boolean(woDateStrOnly && woDateStrOnly < todayStrOnly);

                                const clientColorHex = (wo.client_color && wo.client_color.startsWith('#')) ? wo.client_color : colorHex;
                                const borderLeftColorVal = colorHex;
                                const borderColorVal = isCompleted ? 'rgba(148, 163, 184, 0.42)' : `${borderLeftColorVal}45`;
                                const isExternalSource = ['public_calculator', 'partner_portal', 'devis_online'].includes(wo.source_system) || wo.is_quote;

                                const lat = wo.site_latitude || wo.site_lat;
                                const lng = wo.site_longitude || wo.site_lng;
                                const staticMapLoc = (lat && lng) ? `${lat},${lng}` : null;
                                const isOrderToday = woDateStrOnly === todayStrOnly;
                                const isFuture = Boolean(woDateStrOnly && woDateStrOnly > todayStrOnly);
                                const rawGpsPres = isOrderToday ? todayPresence[String(wo.id)] : null;
                                // Show at_site & departed on ALL today orders (manual completed + open) for GPS verification; en_route only on non-completed
                                const gpsPres = rawGpsPres && (rawGpsPres.state === 'at_site' || rawGpsPres.state === 'departed' || (!isCompleted && rawGpsPres.state === 'en_route'))
                                    ? rawGpsPres
                                    : null;
                                const showWaitingTodayPill = isOrderToday && !gpsPres && !isCompleted && wo.status !== 'done' && wo.status !== 'cancelled';
                                const hasGpsPill = Boolean(gpsPres) || showWaitingTodayPill;
                                const durEst = orderDurationEstimates[String(wo.id)] || null;
                                const showFutureDurationRow = !hasGpsPill && isFuture && !isCompleted && wo.status !== 'done' && wo.status !== 'cancelled' && durEst && durEst.cardTotalMinutes > 0;

                                return (
                                    <div 
                                        key={wo.id}
                                        data-wo-card="true"
                                        draggable={!resizingOrder}
                                        onDragStart={(e) => {
                                            e.stopPropagation();
                                            draggedWoRef.current = wo;
                                            e.dataTransfer.setData("text/plain", String(wo.id));
                                            e.dataTransfer.setData("type", "workOrder");
                                            e.dataTransfer.effectAllowed = "move";
                                            setTimeout(() => {
                                                setIsDragging(true);
                                                setDraggedOrder(wo.id);
                                            }, 0);
                                        }}
                                        onDragEnd={() => {
                                            clearEdgeWeekNav();
                                            setIsDragging(false);
                                            setDraggedOrder(null);
                                        }}
                                        className={`group absolute flex flex-col p-1.5 rounded-xl shadow-sm dark:shadow-[0_4px_14px_rgba(0,0,0,0.45)] border transition-all duration-200 overflow-hidden select-none ${isPast ? '' : 'cursor-move'}
                                            ${!wo.assigned_team_id ? 'border-red-400 dark:border-red-500/80 border-2 border-dashed bg-red-50/90 dark:bg-red-950/45 z-20' : 'border-l-[4px] bg-white dark:bg-[#111c2d] z-10 hover:z-30 hover:scale-[1.02]'}
                                            ${isThisDragged ? 'opacity-50 scale-95 ring-2 ring-blue-500 shadow-xl z-50 !transition-none' : ''}
                                            ${syncing ? 'opacity-70 pointer-events-none' : ''} 
                                            ${isDragging && !isThisDragged ? 'pointer-events-none' : ''}
                                            ${wo.status === 'planning' && wo.client_notified === false ? 'ring-2 ring-red-500 ring-offset-1 dark:ring-offset-slate-900 shadow-[0_0_8px_rgba(239,68,68,0.5)]' : ''}
                                            ${animatingOrder === wo.id ? 'animate-pulse ring-2 ring-green-500 scale-105 z-40' : ''}
                                            ${isSelectingForHolding && !isPast ? 'ring-2 ring-yellow-400 animate-pulse cursor-pointer' : ''}
                                            ${heldOrder?.id === wo.id ? 'ring-2 ring-yellow-400 bg-yellow-50 dark:bg-yellow-900/50' : ''}
                                            ${(pendingReschedule && String(pendingReschedule.id) === String(wo.id)) ? '!transition-none z-[60]' : ''}`}
                                        style={{
                                            top: `${(wo.rowStart - 1) * 136 + 5}px`,
                                            height: 'auto',
                                            minHeight: '122px',
                                            left: leftValue,
                                            width: widthValue,
                                            borderLeftColor: borderLeftColorVal,
                                            borderColor: borderColorVal,
                                            borderWidth: isCompleted ? '1.5px' : undefined,
                                            borderStyle: isCompleted ? 'dashed' : undefined,
                                            opacity: 1,
                                            zIndex: isThisDragged ? 50 : (10 + (wo._layoutIndex || 0)),
                                            pointerEvents: isDragging ? 'auto' : 'auto' // ensure it can receive drops!
                                        }}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            if (isSelectingForHolding) {
                                                if (isPast) {
                                                    showToast(t('planning.cannot_move_past', 'Vous ne pouvez pas déplacer un travail depuis le passé.'), 'error');
                                                    return;
                                                }
                                                setHeldOrder(wo);
                                                setIsSelectingForHolding(false);
                                                return;
                                            }
                                            if (!isDragging) {
                                                if (onOrderClick) onOrderClick(wo);
                                                else navigate(`/admin/work-orders/${wo.id}`, { state: { from: '/admin/planning' } });
                                            }
                                        }}
                                        onDoubleClick={(e) => {
                                            e.stopPropagation();
                                            if (isCompleted) handleUncomplete(wo, e);
                                        }}
                                        onDragEnter={(e) => e.preventDefault()}
                                        onDragOver={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            e.dataTransfer.dropEffect = isCompleted ? 'none' : 'move';
                                        }}
                                        onDrop={async (e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            if (isCompleted) {
                                                openDialog({
                                                    title: 'Lucrare finalizată',
                                                    message: 'Această lucrare este marcată ca Finalizată. Schimbați statusul comenzii pentru a o putea modifica.',
                                                    confirmLabel: 'OK',
                                                    hideCancel: true,
                                                });
                                                return;
                                            }
                                            // Handle Team Drop
                                            const type = e.dataTransfer.getData("type");
                                            if (type === "team") {
                                                const teamId = e.dataTransfer.getData("id");
                                                if (teamId && onTeamDrop) {
                                                    setAnimatingOrder(wo.id);
                                                    setTimeout(() => setAnimatingOrder(null), 1000);
                                                    onTeamDrop(wo.id, teamId);
                                                    // Check 07:00–20:00 legal truck window for this team on that day
                                                    if (woDateStrOnly) {
                                                        const sameDayTeamOrders = (ordersByDateStr[woDateStrOnly] || []).filter(
                                                            o => String(o.assigned_team_id) === String(teamId) && String(o.id) !== String(wo.id)
                                                        );
                                                        const sim = evaluateTeamDaySchedule(sameDayTeamOrders, {
                                                            candidateOrder: { ...wo, assigned_team_id: teamId, __isUnsaved: true },
                                                            schedule: truckSchedule,
                                                        });
                                                        if (sim.exceedsLegalWindow) {
                                                            const teamObj = teams.find(tm => String(tm.id) === String(teamId));
                                                            const teamLabel = teamObj?.team_leader_name || teamObj?.name || '';
                                                            showToast(
                                                                `${t('planning.legal_window_warning_prefix_dyn', 'Attention horaire camions dépassé')} (${sim.windowLabel})${teamLabel ? ` · ${teamLabel}` : ''} : ${sim.formattedTotal} → ~${sim.estimatedEndClock} (+${sim.formattedOvertime})`,
                                                                'warning'
                                                            );
                                                        }
                                                    }
                                                }
                                                return;
                                            }

                                            // Handle Client Drop
                                            if (type === "client") {
                                                const clientId = e.dataTransfer.getData("id");
                                                if (clientId && onClientDrop) {
                                                    setAnimatingOrder(wo.id);
                                                    setTimeout(() => setAnimatingOrder(null), 1000);
                                                    onClientDrop(wo.id, clientId);
                                                }
                                                return;
                                            }
                                            
                                            // Handle Work Order Drop → reschedule dragged order to this card's time
                                            clearEdgeWeekNav();
                                            const draggedWoId = e.dataTransfer.getData("text/plain") || (draggedWoRef.current ? String(draggedWoRef.current.id) : "");
                                            if (!draggedWoId || draggedWoId === String(wo.id)) return;
                                            
                                            const draggedWo = workOrders.find(o => String(o.id) === draggedWoId) || (draggedWoRef.current && String(draggedWoRef.current.id) === draggedWoId ? draggedWoRef.current : null);
                                            if (!draggedWo) return;
                                            draggedWoRef.current = null;
                                            setIsDragging(false);
                                            setDraggedOrder(null);
                                            setHeldOrder(null);

                                            const targetDate = wo.start_date || wo.deadline_date;
                                            const targetTime = wo.start_time || '07:00';

                                            // If same date and same time, nothing to do
                                            if (draggedWo.start_date?.startsWith(targetDate) && draggedWo.start_time === targetTime) return;

                                            const oldDateStr = (draggedWo.start_date || draggedWo.deadline_date || '').split('T')[0];
                                            const targetDateClean = (targetDate || '').split('T')[0];
                                            const isDayChanged = Boolean(oldDateStr && oldDateStr !== targetDateClean);

                                            if (isDayChanged) {
                                                setPlanningTime(targetTime);
                                                setPlanningNotify(false);
                                                setPendingReschedule({
                                                    id: draggedWoId,
                                                    wo: draggedWo,
                                                    old_date: oldDateStr,
                                                    start_date: targetDateClean,
                                                    start_time: targetTime,
                                                    status: draggedWo.status === 'draft' ? 'planning' : undefined,
                                                    isDayChanged: true,
                                                    hadConfirmation: getOrderReminderState(draggedWo).isConfirmed,
                                                    instantSave: false
                                                });
                                                return;
                                            }

                                            setPendingReschedule({
                                                id: draggedWoId,
                                                start_date: targetDate,
                                                start_time: targetTime,
                                                status: draggedWo.status === 'draft' ? 'planning' : undefined,
                                                instantSave: true
                                            });

                                            try {
                                                const res = await apiClient.put(`${apiBasePath}/${draggedWoId}`, {
                                                    start_date: targetDate,
                                                    start_time: targetTime,
                                                    send_notification: false,
                                                    ...(draggedWo.status === 'draft' ? { status: 'planning' } : {})
                                                });
                                                if (onOrderRescheduled) {
                                                    onOrderRescheduled(draggedWoId, targetDate, targetTime, false, undefined, res.data);
                                                }
                                            } catch (err) {
                                                console.error("Failed to instant save rescheduled order", err);
                                            } finally {
                                                setPendingReschedule(null);
                                            }
                                        }}
                                        title={`${wo.quote_number ? `${wo.quote_number} · ` : ''}${(wo.client_name && wo.client_name !== 'None' ? wo.client_name : wo.title)} — ${t('planning.drag_to_move', 'Glisser pour déplacer')}`}
                                    >
                                        {staticMapLoc && (
                                            <div 
                                                className="absolute right-0 bottom-0 w-[62%] pointer-events-none overflow-hidden rounded-br-xl opacity-60 dark:opacity-18 mix-blend-multiply dark:mix-blend-normal dark:invert dark:hue-rotate-180 dark:contrast-125 z-0" 
                                                style={{ top: '46px', WebkitMaskImage: 'linear-gradient(to right, transparent, black 52%)', maskImage: 'linear-gradient(to right, transparent, black 52%)' }}
                                            >
                                                <img 
                                                    src={`https://static-maps.yandex.ru/1.x/?ll=${lng},${lat}&size=400,300&z=14&l=map`} 
                                                    alt="Map" 
                                                    draggable="false"
                                                    className="w-full h-full object-cover pointer-events-none select-none" 
                                                    onError={(e) => { e.target.style.display = 'none'; }}
                                                />
                                            </div>
                                        )}
                                        <div className="flex flex-col flex-1 w-full relative z-10 justify-between">
                                            {/* TOP HEADER: Uniform height & top-aligned name + quote number + m² across ALL cards (past, today, future) */}
                                            <div className="flex flex-col justify-start gap-1 -mx-1.5 -mt-1.5 px-1.5 py-1.5 min-h-[46px] border-b rounded-t-xl" style={{ backgroundColor: borderLeftColorVal + '38', borderColor: borderLeftColorVal + '80' }}>
                                                <div className="flex items-start justify-between gap-1.5 min-w-0">
                                                    <div className="flex items-start gap-1 min-w-0 flex-1">
                                                        {isCompleted ? (
                                                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                                                        ) : isExternalSource ? (
                                                            <div className="w-2 h-2 rounded-full shrink-0 shadow-sm mt-1" style={{ backgroundColor: clientColorHex }} title={t('planning.external_source', 'Source externe / Partenaire')} />
                                                        ) : null}
                                                        <div className="min-w-0 flex-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                                                            <span className="text-[12px] font-extrabold text-slate-950 dark:text-white tracking-tight leading-[1.15] break-words">
                                                                {(wo.client_name && wo.client_name !== 'None' ? wo.client_name : wo.title)}
                                                            </span>
                                                            {wo.quote_number && (
                                                                <span
                                                                    className="text-[9.5px] font-bold text-slate-700 dark:text-slate-200 bg-white/80 dark:bg-slate-900/80 border border-black/10 dark:border-white/15 px-1 py-[1px] rounded tabular-nums leading-none whitespace-nowrap"
                                                                    title={`${t('quotes.number', 'Devis')} ${wo.quote_number}`}
                                                                >
                                                                    {wo.quote_number}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                    {(() => {
                                                        const finalVols = Array.isArray(wo.volumes) ? wo.volumes : [];
                                                        const sumVol = finalVols.reduce((sum, v) => sum + (parseFloat(v.quantity) || 0), 0);
                                                        const fallbackSurf = parseFloat(wo.surface_area) || parseFloat(wo.surface) || parseFloat(wo.surface_m2) || 0;
                                                        const displaySurf = sumVol > 0 ? parseFloat(sumVol.toFixed(2)) : parseFloat(fallbackSurf.toFixed(2));
                                                        if (displaySurf > 0) {
                                                            return <span className="text-[11px] font-black text-slate-900 dark:text-white shrink-0 bg-white/95 dark:bg-slate-950/85 border border-black/10 dark:border-white/15 px-1.5 py-0.5 rounded shadow-2xs tabular-nums leading-none whitespace-nowrap">{displaySurf}m²</span>;
                                                        }
                                                        return null;
                                                    })()}
                                                </div>
                                                {hasGpsPill && (() => {
                                                    const durTooltip = durEst
                                                        ? `${t('planning.est_work_label', 'Travail')}: ${durEst.formattedWork} (${durEst.surfaceM2} m² · ${durEst.avgThicknessCm} cm) + ${t('planning.est_drive_label', 'Trajet')}: ${durEst.formattedDrive} (${durEst.driveKm} km)${durEst.estimatedEndClock ? ` · ${t('planning.est_team_day', 'Journée équipe')}: ${durEst.formattedTeamTotal} (~${durEst.estimatedEndClock})` : ''}`
                                                        : '';
                                                    if (!gpsPres && showWaitingTodayPill) {
                                                        return (
                                                            <div className="flex items-center justify-between gap-1.5 min-w-0">
                                                                <span
                                                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[9.5px] font-black uppercase tracking-wide shadow-xs shrink-0 leading-none whitespace-nowrap"
                                                                    title={t('planning.gps_waiting_tip', "L'équipe n'est pas encore arrivée sur ce chantier aujourd'hui (GPS)")}
                                                                >
                                                                    <span className="w-1.5 h-1.5 rounded-full bg-white/90" />
                                                                    <span>{t('planning.gps_waiting_pill', 'À venir')}</span>
                                                                </span>
                                                                {durEst && durEst.cardTotalMinutes > 0 && (
                                                                    <span
                                                                        title={durTooltip}
                                                                        className={`inline-flex items-center gap-0.5 text-[9.5px] font-extrabold tabular-nums whitespace-nowrap truncate ${
                                                                            durEst.exceedsLegalWindow
                                                                                ? 'px-1.5 py-0.5 rounded-full bg-rose-600 text-white leading-none'
                                                                                : 'text-slate-700 dark:text-slate-200'
                                                                        }`}
                                                                    >
                                                                        {durEst.exceedsLegalWindow ? (
                                                                            <>
                                                                                <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                                                                                <span>~{durEst.formattedTotal}</span>
                                                                            </>
                                                                        ) : (
                                                                            <>
                                                                                <Clock className="w-2.5 h-2.5 shrink-0 opacity-75" />
                                                                                <span>~{durEst.formattedTotal}</span>
                                                                            </>
                                                                        )}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        );
                                                    }
                                                    const showOtherTeamName = Boolean(gpsPres.vehicle_name && gpsPres.same_team === false);
                                                    if (gpsPres.state === 'en_route') {
                                                        const kmVal = Math.round(gpsPres.estimated_road_km ?? gpsPres.distance_km ?? 0);
                                                        const tip = `${t('planning.gps_en_route_tip', 'Équipe en route vers le chantier (GPS)')}${gpsPres.vehicle_name ? ` · ${gpsPres.vehicle_name}` : ''}${kmVal > 0 ? ` (~${kmVal} km)` : ''}`;
                                                        return (
                                                            <div className="flex items-center justify-between gap-1.5 min-w-0">
                                                                <span
                                                                    className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[9.5px] font-black uppercase tracking-wide shadow-xs shrink-0 leading-none tabular-nums whitespace-nowrap"
                                                                    title={tip}
                                                                >
                                                                    <span className="relative flex h-2 w-2 shrink-0">
                                                                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-85" />
                                                                        <span className="relative inline-flex rounded-full h-2 w-2 bg-white" />
                                                                    </span>
                                                                    <span>{t('planning.gps_en_route', 'En route')}{kmVal > 0 ? ` · ~${kmVal} km` : ''}</span>
                                                                </span>
                                                                {durEst && durEst.cardTotalMinutes > 0 && (
                                                                    <span title={durTooltip} className="inline-flex items-center gap-0.5 text-[9.5px] font-bold text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap shrink-0">
                                                                        <Clock className="w-2.5 h-2.5 opacity-75" />
                                                                        <span>~{durEst.formattedTotal}</span>
                                                                    </span>
                                                                )}
                                                            </div>
                                                        );
                                                    }
                                                    if (gpsPres.state === 'at_site') {
                                                        const estFinishClock = (gpsPres.arrived_at && durEst?.workMinutes > 0)
                                                            ? formatEstimatedEndClock(durEst.workMinutes, parseHHMMToMinutes(gpsPres.arrived_at))
                                                            : null;
                                                        const liveSpan = gpsPres.arrived_at
                                                            ? (estFinishClock ? `${gpsPres.arrived_at} → ~${estFinishClock}` : gpsPres.arrived_at)
                                                            : (estFinishClock ? `~${estFinishClock}` : '');
                                                        const liveTip = [
                                                            t('planning.gps_arrived_live', 'Équipe sur place (GPS)'),
                                                            gpsPres.vehicle_name || null,
                                                            gpsPres.arrived_at ? `${t('planning.gps_arrived_short', 'Arrivée')} ${gpsPres.arrived_at}` : null,
                                                            estFinishClock ? `${t('planning.est_finish_label', 'Fin estimée')} ~${estFinishClock} (${durEst.formattedWork})` : null,
                                                        ].filter(Boolean).join(' · ');
                                                        return (
                                                            <div className="flex items-center justify-between gap-1.5 min-w-0">
                                                                <span
                                                                    className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-full bg-emerald-500 text-white text-[9.5px] font-black uppercase tracking-wide shadow-xs shrink-0 leading-none whitespace-nowrap"
                                                                    title={liveTip}
                                                                >
                                                                    <span className="relative flex h-2 w-2 shrink-0">
                                                                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-85" />
                                                                        <span className="relative inline-flex rounded-full h-2 w-2 bg-white" />
                                                                    </span>
                                                                    <span>LIVE</span>
                                                                </span>
                                                                <span
                                                                    title={liveTip}
                                                                    className="text-[10px] font-bold text-slate-700 dark:text-slate-200 truncate tabular-nums whitespace-nowrap"
                                                                >
                                                                    {liveSpan || (showOtherTeamName ? gpsPres.vehicle_name : '')}
                                                                </span>
                                                            </div>
                                                        );
                                                    }
                                                    if (gpsPres.state === 'departed') {
                                                        const depTip = `${t('planning.gps_departed_done', 'Équipe passée et déjà partie (GPS)')}${gpsPres.vehicle_name ? ` · ${gpsPres.vehicle_name}` : ''}${gpsPres.arrived_at ? ` · ${gpsPres.arrived_at}` : ''}${gpsPres.departed_at ? `–${gpsPres.departed_at}` : ''}`;
                                                        const timeSpan = (gpsPres.arrived_at && gpsPres.departed_at) ? `${gpsPres.arrived_at}–${gpsPres.departed_at}` : (gpsPres.arrived_at || '');
                                                        return (
                                                            <div className="flex items-center justify-between gap-1.5 min-w-0">
                                                                <span
                                                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-600 text-white text-[9.5px] font-black uppercase tracking-wide shadow-xs shrink-0 leading-none whitespace-nowrap"
                                                                    title={depTip}
                                                                >
                                                                    <Check className="w-2.5 h-2.5 stroke-[3.2]" />
                                                                    <span>{t('planning.gps_done_pill', 'Fait')}</span>
                                                                </span>
                                                                <span className="text-[10px] font-bold text-slate-700 dark:text-slate-200 truncate tabular-nums">
                                                                    {showOtherTeamName ? `${gpsPres.vehicle_name}${timeSpan ? ` · ${timeSpan}` : ''}` : timeSpan}
                                                                </span>
                                                            </div>
                                                        );
                                                    }
                                                    return null;
                                                })()}
                                                {showFutureDurationRow && (() => {
                                                    const roadLabel = t(
                                                        `planning.road_${durEst.roadProfile || 'village'}`,
                                                        durEst.roadProfile === 'city' ? 'Ville' : durEst.roadProfile === 'highway_city' ? 'Autoroute + Ville' : durEst.roadProfile === 'highway_village' ? 'Autoroute' : 'Régional / Village'
                                                    );
                                                    const breakdownTip = [
                                                        `${t('planning.est_work_label', 'Travail')}: ${durEst.formattedWork} (${durEst.surfaceM2} m² · ${durEst.avgThicknessCm} cm)`,
                                                        `${t('planning.est_drive_label', 'Trajet')}: ${durEst.formattedDrive} (${durEst.driveKm} km · ${roadLabel} · ~${Math.round(durEst.avgTruckSpeedKmh || 52)} km/h)`,
                                                        durEst.estimatedEndClock
                                                            ? `${t('planning.est_team_day', 'Journée équipe')}: ${durEst.formattedTeamTotal} (${durEst.startTime} → ~${durEst.estimatedEndClock})`
                                                            : null,
                                                        durEst.exceedsLegalWindow
                                                            ? `⚠️ ${t('planning.legal_window_exceeded_tip_dyn', 'Dépasse la plage')} ${durEst.windowLabel} (+${durEst.formattedOvertime})`
                                                            : null,
                                                    ].filter(Boolean).join(' · ');
                                                    return (
                                                        <div className="flex items-center justify-between gap-1.5 min-w-0">
                                                            <span
                                                                title={breakdownTip}
                                                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9.5px] font-extrabold shadow-2xs shrink-0 leading-none tabular-nums whitespace-nowrap ${
                                                                    durEst.exceedsLegalWindow
                                                                        ? 'bg-rose-600 text-white'
                                                                        : 'bg-white/90 dark:bg-slate-950/75 text-slate-800 dark:text-slate-100 border border-black/10 dark:border-white/15'
                                                                }`}
                                                            >
                                                                {durEst.exceedsLegalWindow ? (
                                                                    <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                                                                ) : (
                                                                    <Clock className="w-2.5 h-2.5 shrink-0 text-slate-500 dark:text-slate-400" />
                                                                )}
                                                                <span>~{durEst.formattedTotal}</span>
                                                                {durEst.exceedsLegalWindow && <span>· &gt;{durEst.endTime}</span>}
                                                            </span>
                                                            {durEst.estimatedEndClock && (
                                                                <span
                                                                    title={breakdownTip}
                                                                    className={`text-[9.5px] font-bold truncate tabular-nums ${
                                                                        durEst.exceedsLegalWindow
                                                                            ? 'text-rose-700 dark:text-rose-300 font-black'
                                                                            : 'text-slate-700/90 dark:text-slate-200/85'
                                                                    }`}
                                                                >
                                                                    → {durEst.estimatedEndClock}
                                                                </span>
                                                            )}
                                                        </div>
                                                    );
                                                })()}
                                            </div>

                                            {/* WhatsApp & Email Reminder Button — hidden on past, completed/closed, cancelled, or GPS-arrived/done orders */}
                                            {!isPartner && !isCompleted && wo.status !== 'done' && wo.status !== 'cancelled' && !isPast && gpsPres?.state !== 'departed' && gpsPres?.state !== 'at_site' && (() => {
                                                const { isConfirmed, isSent, sentWhatsapp, sentEmail, issueType, requestedDate } = getOrderReminderState(wo);
                                                const showDualSent = isSent && !isConfirmed && !issueType;
                                                const sentChannelsLabel = sentWhatsapp && sentEmail
                                                    ? t('planning.reminder_status_sent_both', 'Envoyé via WhatsApp ✓ + Email ✓ (en attente de confirmation)')
                                                    : sentWhatsapp
                                                        ? t('planning.reminder_status_sent_wa', 'Envoyé via WhatsApp ✓ uniquement (en attente de confirmation)')
                                                        : t('planning.reminder_status_sent_email', 'Envoyé via Email ✓ uniquement (en attente de confirmation)');
                                                return (
                                                    <button
                                                        type="button"
                                                        onMouseDown={(e) => e.stopPropagation()}
                                                        onClick={(e) => handleOpenReminderModal(wo, e)}
                                                        className={`absolute right-0.5 top-[46px] z-20 flex items-center justify-center transition-all shadow-sm cursor-pointer border ${
                                                            issueType
                                                                ? 'w-[26px] h-[26px] rounded-lg bg-rose-600 hover:bg-rose-700 text-white border-rose-700 ring-1 ring-white/90 animate-pulse'
                                                                : isConfirmed
                                                                    ? 'w-[26px] h-[26px] rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 ring-1 ring-white/90 dark:ring-slate-900/90'
                                                                    : showDualSent
                                                                        ? 'h-[26px] px-1 gap-1 rounded-full bg-white/95 hover:bg-white dark:bg-slate-900/95 border-slate-300/90 dark:border-slate-600 ring-1 ring-white/90 dark:ring-slate-900/90'
                                                                        : 'w-[26px] h-[26px] rounded-lg bg-white/95 hover:bg-emerald-500 dark:bg-slate-900/90 dark:hover:bg-emerald-500 text-emerald-600 hover:text-white dark:text-emerald-400 dark:hover:text-white border-[1.5px] border-emerald-500/90'
                                                        }`}
                                                        title={
                                                            issueType === 'cancel'
                                                                ? t('planning.reminder_status_cancel', 'ALERTĂ: Clientul a cerut ANULAREA lucrării!')
                                                                : issueType === 'reschedule'
                                                                    ? `${t('planning.reminder_status_reschedule', 'ALERTĂ: Clientul cere REPROGRAMARE')}${requestedDate ? ` (${requestedDate})` : ''}`
                                                                    : isConfirmed
                                                                        ? t('planning.reminder_status_confirmed', 'CONFIRMÉ par le client ✓✓ — Cliquez pour les détails / renvoyer')
                                                                        : showDualSent
                                                                            ? sentChannelsLabel
                                                                            : t('planning.send_whatsapp_reminder', 'Non envoyé — Cliquez pour envoyer un rappel WhatsApp & Email au client')
                                                        }
                                                    >
                                                        {issueType ? (
                                                            <AlertTriangle className="w-4 h-4 stroke-[2.6]" />
                                                        ) : isConfirmed ? (
                                                            <CheckCheck className="w-4 h-4 stroke-[2.8]" />
                                                        ) : showDualSent ? (
                                                            <div className="flex items-center gap-1.5">
                                                                <span
                                                                    className={`relative w-[19px] h-[19px] rounded-full flex items-center justify-center ${
                                                                        sentWhatsapp
                                                                            ? 'bg-emerald-500 text-white'
                                                                            : 'bg-slate-100 dark:bg-slate-800 text-slate-300 dark:text-slate-600'
                                                                    }`}
                                                                >
                                                                    <svg className="w-3 h-3 fill-current" viewBox="0 0 24 24">
                                                                        <path d="M12.031 6.172c-3.181 0-5.767 2.586-5.768 5.766-.001 1.298.38 2.27 1.019 3.287l-.582 2.128 2.182-.573c.978.58 1.911.928 3.145.929 3.178 0 5.767-2.587 5.768-5.766.001-3.187-2.575-5.77-5.764-5.771zm3.392 8.244c-.144.405-.837.774-1.17.824-.299.045-.677.063-1.092-.069-.252-.08-.575-.187-.988-.365-1.739-.751-2.874-2.502-2.961-2.617-.087-.116-.708-.94-.708-1.793s.448-1.273.607-1.446c.159-.173.346-.217.462-.217l.332.006c.106.005.249-.04.39.298.144.347.491 1.2.534 1.287.043.087.072.188.014.304-.058.116-.087.188-.173.289l-.26.304c-.087.086-.177.18-.076.354.101.174.449.741.964 1.201.662.591 1.221.774 1.394.86s.274.072.376-.043c.101-.116.433-.506.549-.68.116-.173.231-.145.39-.087s1.011.477 1.184.564.289.13.332.202c.045.072.045.419-.1.824zm-3.423-14.416c-6.627 0-12 5.373-12 12 0 2.126.556 4.122 1.532 5.854l-1.532 5.596 5.736-1.505c1.694.922 3.633 1.447 5.698 1.447 6.627 0 12-5.373 12-12 0-6.627-5.373-12-12-12z"/>
                                                                    </svg>
                                                                    {sentWhatsapp && (
                                                                        <span className="absolute -bottom-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center border border-white">
                                                                            <Check className="w-1.5 h-1.5 stroke-[4]" />
                                                                        </span>
                                                                    )}
                                                                </span>
                                                                <span
                                                                    className={`relative w-[19px] h-[19px] rounded-full flex items-center justify-center ${
                                                                        sentEmail
                                                                            ? 'bg-sky-500 text-white'
                                                                            : 'bg-slate-100 dark:bg-slate-800 text-slate-300 dark:text-slate-600'
                                                                    }`}
                                                                >
                                                                    <Mail className="w-2.5 h-2.5 stroke-[2.6]" />
                                                                    {sentEmail && (
                                                                        <span className="absolute -bottom-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center border border-white">
                                                                            <Check className="w-1.5 h-1.5 stroke-[4]" />
                                                                        </span>
                                                                    )}
                                                                </span>
                                                            </div>
                                                        ) : (
                                                            <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                                                                <path d="M12.031 6.172c-3.181 0-5.767 2.586-5.768 5.766-.001 1.298.38 2.27 1.019 3.287l-.582 2.128 2.182-.573c.978.58 1.911.928 3.145.929 3.178 0 5.767-2.587 5.768-5.766.001-3.187-2.575-5.77-5.764-5.771zm3.392 8.244c-.144.405-.837.774-1.17.824-.299.045-.677.063-1.092-.069-.252-.08-.575-.187-.988-.365-1.739-.751-2.874-2.502-2.961-2.617-.087-.116-.708-.94-.708-1.793s.448-1.273.607-1.446c.159-.173.346-.217.462-.217l.332.006c.106.005.249-.04.39.298.144.347.491 1.2.534 1.287.043.087.072.188.014.304-.058.116-.087.188-.173.289l-.26.304c-.087.086-.177.18-.076.354.101.174.449.741.964 1.201.662.591 1.221.774 1.394.86s.274.072.376-.043c.101-.116.433-.506.549-.68.116-.173.231-.145.39-.087s1.011.477 1.184.564.289.13.332.202c.045.072.045.419-.1.824zm-3.423-14.416c-6.627 0-12 5.373-12 12 0 2.126.556 4.122 1.532 5.854l-1.532 5.596 5.736-1.505c1.694.922 3.633 1.447 5.698 1.447 6.627 0 12-5.373 12-12 0-6.627-5.373-12-12-12z"/>
                                                            </svg>
                                                        )}
                                                    </button>
                                                );
                                            })()}

                                            {/* ROW 2: Work Type & Thickness (avoids duplicating m² for single-volume orders so 'Chape' is never cut to 'C...') */}
                                            <div className="flex flex-col gap-0.5 mt-1 w-full">
                                                {(() => {
                                                    const finalVols = Array.isArray(wo.volumes) ? wo.volumes : [];
                                                    
                                                    if (finalVols.length > 0) {
                                                        const isSingleVol = finalVols.length === 1;
                                                        const isGenericChape = (raw) => !raw || /^(chape|[sșş]ap[aăâ])(\s*\d+)?$/i.test(String(raw).trim());
                                                        const chapeCount = finalVols.filter(v => isGenericChape(v.name || v.label)).length;
                                                        let chapeIdx = 0;
                                                        return finalVols.slice(0, 2).map((vol, idx) => {
                                                            let displayName = String(vol.name || vol.label || '').trim();
                                                            if (isGenericChape(displayName)) {
                                                                chapeIdx += 1;
                                                                displayName = chapeCount > 1 ? `Chape ${chapeIdx}` : 'Chape';
                                                            }
                                                            const qtyPart = (!isSingleVol && vol.quantity) ? `${vol.quantity}m²` : '';
                                                            const thickPart = vol.thickness ? (isSingleVol ? `• ${vol.thickness}cm` : `×${vol.thickness}cm`) : '';
                                                            return (
                                                                <div key={idx} className="flex items-center text-[11.5px] text-slate-900 dark:text-slate-100 font-extrabold w-full leading-tight min-w-0">
                                                                    <Layers className="w-3.5 h-3.5 text-slate-500 dark:text-sky-400 mr-1 shrink-0" />
                                                                    <span className="truncate">{displayName}</span>
                                                                    {(qtyPart || thickPart) && (
                                                                        <span className="ml-1 shrink-0 tabular-nums font-black text-slate-950 dark:text-white">
                                                                            {qtyPart}{thickPart}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            );
                                                        });
                                                    } else {
                                                        const fallbackSurf = parseFloat(wo.surface_area) || parseFloat(wo.surface) || parseFloat(wo.surface_m2) || 0;
                                                        const fallbackThick = parseFloat(wo.thickness) || parseFloat(wo.thickness_cm) || 0;
                                                        if (fallbackSurf > 0) {
                                                            return (
                                                                <div className="flex items-center text-[11.5px] text-slate-900 dark:text-slate-100 font-extrabold w-full leading-tight min-w-0">
                                                                    <Layers className="w-3.5 h-3.5 text-slate-500 dark:text-sky-400 mr-1 shrink-0" />
                                                                    <span className="truncate">Chape</span>
                                                                    {fallbackThick > 0 && (
                                                                        <span className="ml-1 shrink-0 tabular-nums font-black text-slate-950 dark:text-white">
                                                                            • {fallbackThick}cm
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            );
                                                        }
                                                    }
                                                    return null;
                                                })()}
                                            </div>

                                            {/* ROW 3: Clean City / Locality Name across full card width */}
                                            <div
                                                className="flex items-center gap-1 mt-0.5 text-[11.5px] text-slate-900 dark:text-slate-100 font-bold truncate leading-tight"
                                                title={(wo.site_address || wo.site?.address || wo.address) || ''}
                                            >
                                                <MapPin className="w-3.5 h-3.5 shrink-0 text-rose-500 dark:text-rose-400" />
                                                <span className="truncate">
                                                    {formatAddressCityFirst(wo.site_address || wo.site?.address || wo.address) || t('common.no_location', 'Aucune adresse')}
                                                </span>
                                            </div>

                                            {/* ROW 4 (BOTTOM): Sand (T), Distance (KM) and Weather nicely styled over the map */}
                                            <div className="flex items-center justify-between gap-1 mt-1 pt-1 border-t" style={{ borderColor: borderLeftColorVal + '40' }}>
                                                <div className="flex items-center gap-1 min-w-0">
                                                    {(() => {
                                                        const sandVal = calculateOrderSand(wo);
                                                        return sandVal > 0 ? (
                                                            <span className="text-[11px] text-amber-800 dark:text-amber-300 font-black bg-amber-50/95 dark:bg-amber-500/20 border border-amber-200/90 dark:border-amber-400/35 px-1.5 py-0.5 rounded shadow-2xs shrink-0 tabular-nums leading-none">
                                                                {sandVal.toFixed(1)}T
                                                            </span>
                                                        ) : null;
                                                    })()}
                                                    {(() => {
                                                        const distInfo = getDistanceInfoForOrder(wo);
                                                        return distInfo ? (
                                                            <span
                                                                title={distInfo.tooltip}
                                                                className="text-[11px] text-fuchsia-700 dark:text-fuchsia-300 font-extrabold bg-white/90 dark:bg-slate-900/80 px-1.5 py-0.5 rounded border border-fuchsia-200/70 dark:border-fuchsia-800/40 shadow-2xs tabular-nums leading-none whitespace-nowrap"
                                                            >
                                                                {distInfo.text}
                                                            </span>
                                                        ) : null;
                                                    })()}
                                                </div>
                                                
                                                <div className="flex items-center shrink-0">
                                                    {!isCompleted && wo.status !== 'done' && wo.status !== 'cancelled' && gpsPres?.state !== 'departed' && (
                                                        <span className="text-[11px] text-slate-900 dark:text-slate-100 font-extrabold bg-white/90 dark:bg-slate-900/80 px-1.5 py-0.5 rounded border border-slate-200/80 dark:border-slate-700/60 shadow-2xs leading-none">
                                                            <WeatherWidget lat={wo.site_latitude || 50.8503} lon={wo.site_longitude || 4.3517} dateStr={(wo.start_date || wo.deadline_date) + (wo.start_time ? `T${wo.start_time}` : '')} compact={true} />
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                            
                                            {/* RESIZE HANDLE */}
                                            {!isCompleted && isPartner && (
                                                <div 
                                                    className="absolute right-0 bottom-0 w-12 h-12 cursor-ew-resize z-20 flex items-end justify-end touch-none"
                                                    onPointerDown={(e) => handleResizeStart(e, wo)}
                                                    onMouseDown={(e) => e.stopPropagation()}
                                                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
                                                    title="Trage pentru a extinde durata"
                                                >
                                                    <div className="w-0 h-0 border-l-[18px] border-l-transparent border-b-[18px] border-b-slate-700 dark:border-b-slate-500 rounded-br-[10px] opacity-90"></div>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                    </div>
                </div>
            </div>
            {/* Planning Modal — Apple HIG Sheet / Alert */}
            {pendingReschedule && !pendingReschedule.instantSave && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/45 backdrop-blur-md p-4 animate-in fade-in duration-200" onClick={() => setPendingReschedule(null)}>
                    <div className="w-full max-w-[420px] rounded-[24px] bg-[#F2F4F8] dark:bg-slate-900 text-slate-900 dark:text-white backdrop-blur-3xl saturate-150 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] p-3.5 overflow-hidden animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
                        <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 shadow-[0_1px_2px_rgba(15,23,42,0.05)] p-5">
                            <div className="w-12 h-12 rounded-full bg-sky-500/15 dark:bg-sky-500/20 border border-sky-500/25 flex items-center justify-center mx-auto mb-3">
                                <CalendarIcon className="w-6 h-6 text-sky-600 dark:text-sky-400" />
                            </div>
                            <h3 className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-white text-center">
                                {pendingReschedule.isDayChanged
                                    ? t('planning.reschedule_modal_title', 'Mutare Lucrare pe Altă Zi')
                                    : t('planning.modal_title', 'Détails de Planification')}
                            </h3>
                            {pendingReschedule.wo && (
                                <p className="text-[12.5px] font-semibold text-slate-500 dark:text-slate-400 text-center mt-0.5 truncate">
                                    {(pendingReschedule.wo.client_name && pendingReschedule.wo.client_name !== 'None') ? pendingReschedule.wo.client_name : pendingReschedule.wo.title}
                                    {pendingReschedule.wo.quote_number ? ` • ${pendingReschedule.wo.quote_number}` : ''}
                                </p>
                            )}
                            {pendingReschedule.isDayChanged && pendingReschedule.old_date && (
                                <div className="flex items-center justify-center gap-2 mt-2.5">
                                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-bold bg-sky-500/15 text-sky-800 dark:text-sky-300 border border-sky-500/25 tabular-nums">
                                        📅 {pendingReschedule.old_date.split('-').reverse().join('/')} ➔ {(pendingReschedule.start_date || '').split('-').reverse().join('/')}
                                    </span>
                                </div>
                            )}
                            
                            <div className="space-y-3.5 mt-4">
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">{t('planning.arrival_date', 'Date d\'arrivée')}</label>
                                        <input 
                                            type="date" 
                                            value={pendingReschedule.start_date || ''}
                                            onChange={e => setPendingReschedule({...pendingReschedule, start_date: e.target.value})}
                                            className="w-full h-10 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-300/90 dark:border-slate-700 rounded-[12px] text-sm font-medium outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">{t('planning.arrival_time', 'Heure (estimée)')}</label>
                                        <input 
                                            type="time" 
                                            value={planningTime}
                                            onChange={e => setPlanningTime(e.target.value)}
                                            className="w-full h-10 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-300/90 dark:border-slate-700 rounded-[12px] text-sm font-medium outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                                        />
                                    </div>
                                </div>
                                {pendingReschedule.isDayChanged && (
                                    <div className="flex items-start gap-2.5 p-3 bg-amber-500/15 border border-amber-500/30 rounded-[12px]">
                                        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                                        <span className="text-[11.5px] font-semibold text-amber-900 dark:text-amber-200 leading-snug">
                                            {t('planning.reconfirm_reset_notice', 'Confirmarea anterioară se resetează. Clientul va trebui să reconfirme noua dată pentru ca bifa verde (✓✓) să reapară.')}
                                        </span>
                                    </div>
                                )}
                                {(() => {
                                    const targetDate = pendingReschedule.start_date;
                                    const movedWo = pendingReschedule.wo || workOrders.find(o => String(o.id) === String(pendingReschedule.id));
                                    if (!targetDate || !movedWo || !movedWo.assigned_team_id) return null;
                                    const targetDayOrders = (workOrders || []).filter(o => {
                                        const ds = (o.start_date || o.deadline_date || '').split('T')[0];
                                        return ds === targetDate && String(o.assigned_team_id) === String(movedWo.assigned_team_id) && String(o.id) !== String(movedWo.id);
                                    });
                                    const sim = evaluateTeamDaySchedule(targetDayOrders, {
                                        candidateOrder: { ...movedWo, start_date: targetDate, start_time: planningTime || movedWo.start_time, __isUnsaved: true },
                                        schedule: truckSchedule,
                                    });
                                    if (!sim.totalMinutes) return null;
                                    if (sim.exceedsLegalWindow) {
                                        return (
                                            <div className="flex items-start gap-2.5 p-3 bg-rose-500/12 border border-rose-500/35 rounded-[12px]">
                                                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 mt-0.5 shrink-0" />
                                                <div className="min-w-0">
                                                    <div className="text-[12.5px] font-bold text-rose-900 dark:text-rose-200 leading-snug">
                                                        {t('planning.legal_window_exceeded_title_dyn', 'Dépassement horaire camions')} ({sim.windowLabel})
                                                    </div>
                                                    <div className="text-[11.5px] font-semibold text-rose-800/90 dark:text-rose-300 mt-0.5 tabular-nums">
                                                        {t('planning.est_team_day', 'Journée équipe')}: <strong>{sim.formattedTotal}</strong> ({t('planning.est_work_label', 'Travail')} {sim.formattedWork} + {t('planning.est_drive_label', 'Trajet')} {sim.formattedDrive}) → ~<strong>{sim.estimatedEndClock}</strong> (+{sim.formattedOvertime})
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    }
                                    return (
                                        <div className="flex items-center justify-between gap-2 px-3 py-2 bg-emerald-500/10 border border-emerald-500/25 rounded-[12px] text-[11.5px] font-semibold text-emerald-900 dark:text-emerald-200 tabular-nums">
                                            <span className="inline-flex items-center gap-1.5">
                                                <Clock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                                <span>{t('planning.est_team_day', 'Journée équipe')}: <strong>{sim.formattedTotal}</strong></span>
                                            </span>
                                            <span>{sim.startTime} → ~{sim.estimatedEndClock}</span>
                                        </div>
                                    );
                                })()}
                                {(() => {
                                    const holiday = PUBLIC_HOLIDAYS_BE.find(h => h.date === pendingReschedule.start_date);
                                    if (holiday) {
                                        return (
                                            <div className="flex items-start gap-2 p-3 bg-rose-500/10 border border-rose-500/25 rounded-[12px]">
                                                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 mt-0.5 flex-shrink-0" />
                                                <div className="flex flex-col">
                                                    <span className="text-[13px] font-semibold text-rose-900 dark:text-rose-200">
                                                        {t('planning.holiday_warning', 'Attention : Jour férié')}
                                                    </span>
                                                    <span className="text-xs text-rose-700 dark:text-rose-300">
                                                        {t(`holidays.${holiday.name.replace(/[^a-zA-Z]/g, '').toLowerCase()}`, holiday.name)}
                                                    </span>
                                                </div>
                                            </div>
                                        );
                                    }
                                    return null;
                                })()}
                                <div 
                                    onClick={() => setPlanningNotify(!planningNotify)}
                                    className={`flex items-start gap-3 p-3 rounded-[12px] cursor-pointer transition-colors border ${
                                        planningNotify 
                                            ? 'bg-emerald-500/15 border-emerald-500/30 dark:bg-emerald-500/15 dark:border-emerald-500/30' 
                                            : 'bg-slate-50 border-slate-200/80 hover:border-slate-300 dark:bg-slate-900/50 dark:border-slate-700'
                                    }`}
                                >
                                    <div className="flex h-5 items-center">
                                        <input
                                            type="checkbox"
                                            checked={planningNotify}
                                            readOnly
                                            className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 pointer-events-none"
                                        />
                                    </div>
                                    <div className="flex flex-col">
                                        <span className={`text-[13px] font-bold leading-5 ${planningNotify ? 'text-emerald-900 dark:text-emerald-100' : 'text-slate-900 dark:text-white'}`}>
                                            {isPartner ? 'Envoyer une notification à Davide Chape' : t('planning.send_notification', 'Trimite mesaj clientului pe WhatsApp și Email')}
                                        </span>
                                        <span className={`text-[11.5px] leading-snug ${planningNotify ? 'text-emerald-800 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}`}>
                                            {isPartner ? 'Un email sera envoyé avec les détails de la modification' : t('planning.notification_desc', 'Anunță noua dată pe WhatsApp & Email și cere reconfirmarea (OK / REPORT / ANNULER)')}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div className="flex items-center gap-2.5 mt-3">
                            <button 
                                type="button"
                                onClick={() => setPendingReschedule(null)}
                                className="flex-1 h-10 px-4 bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300/90 dark:border-slate-600/80 rounded-[14px] text-[13.5px] font-semibold transition-all cursor-pointer"
                            >
                                {t('planning.cancel_btn', 'Annuler')}
                            </button>
                            <button 
                                type="button"
                                onClick={async () => {
                                    if (!pendingReschedule) return;
                                    if (syncing) return;
                                    
                                    const { id, start_date, deadline_date, status, isDayChanged } = pendingReschedule;
                                    setSyncing(true);
                                    
                                    try {
                                        const updatePayload = {
                                            start_date,
                                            start_time: planningTime,
                                            send_notification: planningNotify,
                                            ...(deadline_date ? { deadline_date } : {}),
                                            ...(status ? { status } : {})
                                        };
                                        const res = await apiClient.put(`${apiBasePath}/${id}`, updatePayload);
                                        if (isDayChanged) {
                                            setConfirmedOrderIds(prev => {
                                                const next = new Set(prev);
                                                next.delete(id);
                                                return next;
                                            });
                                            if (planningNotify) {
                                                setRemindedOrderIds(prev => new Set(prev).add(id));
                                            } else {
                                                setRemindedOrderIds(prev => {
                                                    const next = new Set(prev);
                                                    next.delete(id);
                                                    return next;
                                                });
                                            }
                                        }
                                        if (onOrderRescheduled) {
                                            onOrderRescheduled(id, start_date, planningTime, false, undefined, res.data);
                                        } else {
                                            window.location.reload();
                                        }
                                        setPendingReschedule(null);
                                    } catch (error) {
                                        console.error("Eroare la mutare/planificare comanda:", error);
                                    } finally {
                                        setSyncing(false);
                                    }
                                }}
                                disabled={syncing}
                                className={`flex-1 h-10 px-4 bg-sky-600 hover:bg-sky-700 text-white rounded-[14px] text-[13.5px] font-semibold shadow-sm shadow-sky-600/20 transition-all flex items-center justify-center gap-2 cursor-pointer ${syncing ? 'opacity-70 cursor-wait' : ''}`}
                            >
                                {syncing ? (
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                    t('planning.save_btn', 'Enregistrer')
                                )}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Delete Confirmation Popup — Apple HIG Alert */}
            {orderToDelete && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/45 backdrop-blur-md p-4 animate-in fade-in duration-200" onClick={() => setOrderToDelete(null)}>
                    <div className="w-full max-w-[360px] rounded-[24px] bg-[#F2F4F8] dark:bg-slate-900 text-slate-900 dark:text-white backdrop-blur-3xl saturate-150 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] p-3.5 overflow-hidden animate-in zoom-in-95 duration-200 text-center" onClick={e => e.stopPropagation()}>
                        <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 shadow-[0_1px_2px_rgba(15,23,42,0.05)] p-5">
                            <div className="w-12 h-12 rounded-full bg-rose-500/15 dark:bg-rose-500/20 border border-rose-500/25 flex items-center justify-center mx-auto mb-3.5">
                                <Trash2 className="w-6 h-6 text-rose-600 dark:text-rose-400" />
                            </div>
                            <h3 className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-white leading-snug">{t('admin_overview.delete_order', 'Supprimer la commande')}</h3>
                            <p className="text-[13.5px] text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
                                {t('admin_overview.delete_order_confirm', 'Êtes-vous sûr de vouloir supprimer la commande')} <span className="font-semibold text-slate-800 dark:text-slate-200">"{orderToDelete.title}"</span> ?
                            </p>
                        </div>
                        <div className="flex items-center gap-2.5 mt-3">
                            <button 
                                type="button"
                                onClick={() => setOrderToDelete(null)}
                                className="flex-1 h-10 px-4 bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300/90 dark:border-slate-600/80 rounded-[14px] text-[13.5px] font-semibold transition-all cursor-pointer"
                            >
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button 
                                type="button"
                                onClick={async () => {
                                    const idToDelete = orderToDelete.id;
                                    setDeletedIds(prev => new Set(prev).add(idToDelete));
                                    setOrderToDelete(null);
                                    try {
                                        await apiClient.delete(`${apiBasePath}/${idToDelete}`);
                                        prunePlanningCaches(idToDelete);
                                        if (onOrderRescheduled) onOrderRescheduled(idToDelete, undefined, undefined, false, undefined, { _deleted: true });
                                        else window.location.reload();
                                    } catch (e) {
                                        console.error("Eroare la stergere:", e);
                                        setDeletedIds(prev => {
                                            const next = new Set(prev);
                                            next.delete(idToDelete);
                                            return next;
                                        });
                                    }
                                }}
                                className="flex-1 h-10 px-4 bg-rose-600 hover:bg-rose-700 text-white rounded-[14px] text-[13.5px] font-semibold shadow-sm shadow-rose-600/20 transition-all flex items-center justify-center gap-2 cursor-pointer"
                            >
                                {t('common.yes_delete', 'Supprimer')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Client Reminder & Confirmation Request Modal — Apple HIG Sheet / Alert */}
            {reminderModalOrder && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/45 backdrop-blur-md p-4 animate-in fade-in duration-200" onClick={() => !sendingReminder && setReminderModalOrder(null)}>
                    <div className="w-full max-w-[440px] rounded-[24px] bg-[#F2F4F8] dark:bg-slate-900 text-slate-900 dark:text-white backdrop-blur-3xl saturate-150 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] p-3.5 overflow-hidden animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
                        <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 shadow-[0_1px_2px_rgba(15,23,42,0.05)] p-5">
                            <div className="w-12 h-12 rounded-full bg-emerald-500/15 dark:bg-emerald-500/20 border border-emerald-500/25 flex items-center justify-center mx-auto mb-3">
                                <MessageCircle className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
                            </div>
                            <h3 className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-white text-center">
                                {t('planning.reminder_modal_title', 'Rappel Client & Demande de Confirmation')}
                            </h3>
                            <p className="text-[12.5px] font-semibold text-slate-500 dark:text-slate-400 text-center mt-0.5 truncate">
                                {(reminderModalOrder.client_name && reminderModalOrder.client_name !== 'None') ? reminderModalOrder.client_name : reminderModalOrder.title}
                                {reminderModalOrder.quote_number ? ` • ${reminderModalOrder.quote_number}` : ''}
                            </p>

                            {/* Client Contact & Status Pills */}
                            <div className="flex flex-wrap items-center justify-center gap-1.5 mt-3">
                                {reminderModalOrder.client_phone ? (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/25 tabular-nums">
                                        WhatsApp: {reminderModalOrder.client_phone}
                                    </span>
                                ) : (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/25">
                                        {t('planning.no_phone_on_order', 'Sans téléphone WhatsApp')}
                                    </span>
                                )}
                                {reminderModalOrder.client_email && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-sky-500/15 text-sky-800 dark:text-sky-300 border border-sky-500/25 truncate max-w-[210px]">
                                        {reminderModalOrder.client_email}
                                    </span>
                                )}
                            </div>

                            {/* Quick 1-Tap Live Track Bar (today's unarrived orders without active issue — works even without client phone) */}
                            {isLiveLinkEligibleToday(reminderModalOrder) && !getOrderReminderState(reminderModalOrder).issueType && (
                                <div className="mt-3 p-2.5 rounded-[14px] bg-sky-500/10 dark:bg-sky-500/15 border border-sky-500/25 flex flex-col gap-2">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-extrabold text-sky-900 dark:text-sky-200 tracking-tight min-w-0">
                                            <MapPin className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                                            <span className="truncate">{t('planning.quick_live_link_title', 'Lien Live Client (suivi camion)')}</span>
                                        </span>
                                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-white/85 dark:bg-slate-800 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-700/60 uppercase shrink-0">
                                            {reminderLang.toUpperCase()}
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-2 gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => handleQuickCopyLiveLink(reminderModalOrder, reminderLang)}
                                            className={`h-9 px-2.5 rounded-[10px] text-[12px] font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer border ${
                                                copiedQuickLiveLink
                                                    ? 'bg-emerald-600 text-white border-emerald-700 shadow-2xs'
                                                    : 'bg-white dark:bg-slate-800 hover:bg-sky-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border-slate-200/90 dark:border-slate-700 shadow-2xs'
                                            }`}
                                        >
                                            {copiedQuickLiveLink ? <Check className="w-3.5 h-3.5 stroke-[2.6] shrink-0" /> : <Copy className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />}
                                            <span className="truncate">
                                                {copiedQuickLiveLink
                                                    ? t('planning.live_link_copied_short', 'Copié !')
                                                    : t('planning.copy_live_link', 'Copier le lien')}
                                            </span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleQuickShareLiveLink(reminderModalOrder, reminderLang)}
                                            className="h-9 px-2.5 rounded-[10px] text-[12px] font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white border border-emerald-700 shadow-2xs"
                                        >
                                            <Share2 className="w-3.5 h-3.5 shrink-0" />
                                            <span className="truncate">{t('planning.share_live_whatsapp', 'Partager / WhatsApp')}</span>
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Live Status Banner + Manual Confirmation Toggle */}
                            {(() => {
                                const { isConfirmed, isSent, issueType, requestedDate, issueMessage } = getOrderReminderState(reminderModalOrder);
                                return (
                                    <div className={`mt-3.5 p-2.5 rounded-[12px] border flex flex-col gap-1.5 ${
                                        issueType
                                            ? 'bg-rose-500/15 border-rose-500/35 text-rose-900 dark:text-rose-200'
                                            : isConfirmed
                                                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-900 dark:text-emerald-200'
                                                : isSent
                                                    ? 'bg-sky-500/15 border-sky-500/30 text-sky-900 dark:text-sky-200'
                                                    : 'bg-slate-100 dark:bg-slate-900/70 border-slate-200/90 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                                    }`}>
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex items-center gap-2 min-w-0">
                                                {issueType ? (
                                                    <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 stroke-[2.6]" />
                                                ) : isConfirmed ? (
                                                    <CheckCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 stroke-[2.6]" />
                                                ) : isSent ? (
                                                    <Mail className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                                                ) : (
                                                    <Clock className="w-4 h-4 text-slate-400 shrink-0" />
                                                )}
                                                <span className="text-[11.5px] font-bold leading-snug">
                                                    {issueType === 'cancel'
                                                        ? t('planning.status_cancel_banner', "Le client demande l'ANNULATION du chantier !")
                                                        : issueType === 'reschedule'
                                                            ? `${t('planning.status_reschedule_banner', 'Le client demande un REPORT')}${requestedDate ? ` → ${requestedDate}` : ''}`
                                                            : isConfirmed
                                                                ? t('planning.status_confirmed_banner', 'Confirmé par le client ✓✓')
                                                                : isSent
                                                                    ? t('planning.status_sent_banner', 'Rappel envoyé — en attente de confirmation')
                                                                    : t('planning.status_not_sent_banner', 'Rappel non envoyé')}
                                                </span>
                                            </div>
                                            {!issueType && (
                                                <button
                                                    type="button"
                                                    disabled={togglingConfirm}
                                                    onClick={() => handleToggleReminderConfirm(reminderModalOrder, !isConfirmed)}
                                                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all shrink-0 cursor-pointer border ${
                                                        isConfirmed
                                                            ? 'bg-white/90 hover:bg-rose-50 text-slate-700 hover:text-rose-600 border-slate-300/80'
                                                            : 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 shadow-2xs'
                                                    }`}
                                                >
                                                    {isConfirmed
                                                        ? t('planning.unmark_confirmed_btn', 'Annuler')
                                                        : t('planning.mark_confirmed_btn', '✓✓ Marquer confirmé')}
                                                </button>
                                            )}
                                        </div>
                                        {issueType && issueMessage && (
                                            <div className="text-[11px] font-semibold text-rose-800 dark:text-rose-300 bg-white/70 dark:bg-slate-900/60 px-2.5 py-1.5 rounded-lg border border-rose-500/20">
                                                💬 "{issueMessage}"
                                            </div>
                                        )}
                                        {issueType === 'cancel' && (
                                            <div className="flex items-center justify-end pt-1">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const targetWo = reminderModalOrder;
                                                        openDialog({
                                                            title: t('planning.cancel_order_confirm_title', 'Annuler ce chantier ?'),
                                                            message: `${targetWo.client_name || targetWo.title || ''} — ${t('planning.cancel_order_confirm_msg', 'Confirmez-vous l’annulation de ce chantier suite à la demande du client ?')}`,
                                                            confirmLabel: t('planning.cancel_order_btn', 'Annuler le chantier'),
                                                            danger: true,
                                                            onConfirm: async () => {
                                                                try {
                                                                    await apiClient.put(`${apiBasePath}/${targetWo.id}`, { status: 'cancelled' });
                                                                    setReminderModalOrder(null);
                                                                    showToast(t('planning.cancel_order_success', 'Chantier annulé.'), 'success');
                                                                    if (onOrderComplete) onOrderComplete();
                                                                    else if (onOrderRescheduled) onOrderRescheduled();
                                                                } catch (err) {
                                                                    showToast(err?.response?.data?.detail || t('common.error', 'Erreur'), 'error');
                                                                }
                                                            }
                                                        });
                                                    }}
                                                    className="h-9 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[12px] font-extrabold inline-flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer whitespace-nowrap"
                                                >
                                                    <X className="w-3.5 h-3.5 shrink-0" />
                                                    <span>{t('planning.cancel_order_btn', 'Annuler le chantier')}</span>
                                                </button>
                                            </div>
                                        )}
                                        {issueType === 'reschedule' && (
                                            <div className="flex items-center gap-1.5 pt-1">
                                                <input
                                                    type="date"
                                                    value={quickRescheduleDate}
                                                    onChange={(e) => setQuickRescheduleDate(e.target.value)}
                                                    disabled={reschedulingFromGuard}
                                                    className="flex-1 min-w-0 h-9 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-rose-300/90 dark:border-rose-700/70 text-[13px] font-bold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]/40 tabular-nums"
                                                />
                                                <button
                                                    type="button"
                                                    disabled={reschedulingFromGuard || !quickRescheduleDate}
                                                    onClick={() => handleRescheduleFromGuard(quickRescheduleDate)}
                                                    className="h-9 px-3 rounded-lg bg-[color:var(--tenant-bg)] hover:brightness-95 disabled:opacity-50 text-[color:var(--tenant-accent-fg,#ffffff)] text-[12px] font-extrabold inline-flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer whitespace-nowrap shrink-0"
                                                >
                                                    {reschedulingFromGuard ? (
                                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                    ) : (
                                                        <CalendarIcon className="w-3.5 h-3.5 shrink-0" />
                                                    )}
                                                    <span>{t('planning.date_mismatch_move_btn', 'Reprogrammer')}</span>
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                );
                            })()}

                            {/* Mode Switcher: ONLY show Live Truck tab when job is scheduled TODAY without active issue */}
                            {isLiveLinkEligibleToday(reminderModalOrder) && !getOrderReminderState(reminderModalOrder).issueType && (
                                <div className="grid grid-cols-2 gap-1 p-1 mt-3.5 rounded-[12px] bg-slate-100 dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setReminderMode('reminder');
                                            setReminderText(buildReminderMessage(reminderModalOrder, reminderLang));
                                        }}
                                        className={`h-8 px-2.5 rounded-[9px] text-[11.5px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                                            reminderMode === 'reminder'
                                                ? 'bg-white dark:bg-slate-800 text-slate-950 dark:text-white shadow-2xs'
                                                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                                        }`}
                                    >
                                        <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                                        <span className="truncate">{t('planning.whatsapp_mode_reminder', 'Rappel & Confirmation')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setReminderMode('live_track');
                                            setReminderText(buildLiveTrackMessage(reminderModalOrder, reminderLang));
                                        }}
                                        className={`h-8 px-2.5 rounded-[9px] text-[11.5px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                                            reminderMode === 'live_track'
                                                ? 'bg-white dark:bg-slate-800 text-sky-700 dark:text-sky-300 shadow-2xs'
                                                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                                        }`}
                                    >
                                        <Truck className="w-3.5 h-3.5 shrink-0" />
                                        <span className="truncate">{t('planning.whatsapp_mode_live_track', 'Position Live (Uber)')}</span>
                                    </button>
                                </div>
                            )}

                            {reminderMode === 'live_track' && (
                                <div className="mt-2.5 px-2.5 py-2 rounded-[10px] bg-sky-500/10 border border-sky-500/25 flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-semibold text-sky-900 dark:text-sky-200 leading-snug">
                                        {t('planning.live_track_temp_hint', "Page dédiée sans prix — valable uniquement le jour du chantier jusqu'à l'arrivée du camion.")}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const url = getLiveTrackUrl(reminderModalOrder, reminderLang);
                                            navigator.clipboard?.writeText(url);
                                            showToast(t('planning.live_link_copied', 'Lien live copié !'), 'success');
                                        }}
                                        className="px-2 py-1 rounded-lg bg-white dark:bg-slate-800 hover:bg-sky-50 border border-sky-300/80 dark:border-sky-600/60 text-sky-700 dark:text-sky-300 text-[10.5px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                                    >
                                        <Copy className="w-3 h-3" />
                                        <span>{t('planning.copy_live_link', 'Copier le lien')}</span>
                                    </button>
                                </div>
                            )}

                            {/* Language Switcher (FR | NL | EN) */}
                            <div className="flex items-center justify-between mt-3.5 mb-2">
                                <span className="text-[11.5px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                                    {t('planning.reminder_language', 'Langue du message')}
                                </span>
                                <div className="inline-flex items-center gap-0.5 bg-slate-100 dark:bg-slate-900 p-0.5 rounded-full border border-slate-200/90 dark:border-slate-700">
                                    {[
                                        { code: 'fr', label: 'FR' },
                                        { code: 'nl', label: 'NL' },
                                        { code: 'en', label: 'EN' }
                                    ].map(l => (
                                        <button
                                            key={l.code}
                                            type="button"
                                            onClick={() => {
                                                setReminderLang(l.code);
                                                setReminderText(
                                                    reminderMode === 'live_track'
                                                        ? buildLiveTrackMessage(reminderModalOrder, l.code)
                                                        : buildReminderMessage(reminderModalOrder, l.code)
                                                );
                                            }}
                                            className={`min-w-[44px] h-6 px-2.5 rounded-full text-[11px] font-bold transition-all cursor-pointer ${
                                                reminderLang === l.code
                                                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                                                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white'
                                            }`}
                                        >
                                            {l.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Editable Message Textarea */}
                            <textarea
                                rows={6}
                                value={reminderText}
                                onChange={(e) => setReminderText(e.target.value)}
                                className="w-full p-3 rounded-[12px] bg-slate-50 dark:bg-slate-950 border border-slate-300/90 dark:border-slate-700 text-[12.5px] font-medium text-slate-800 dark:text-slate-100 leading-relaxed outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 resize-none"
                            />
                        </div>

                        <div className="flex items-center gap-2.5 mt-3">
                            <button
                                type="button"
                                disabled={sendingReminder}
                                onClick={() => setReminderModalOrder(null)}
                                className="flex-1 h-10 px-4 bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300/90 dark:border-slate-600/80 rounded-[14px] text-[13.5px] font-semibold transition-all cursor-pointer"
                            >
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button
                                type="button"
                                disabled={sendingReminder || !reminderText.trim() || (!reminderModalOrder.client_phone && !reminderModalOrder.client_email)}
                                onClick={handleSendReminder}
                                className="flex-[1.35] h-10 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-[14px] text-[13.5px] font-semibold shadow-sm shadow-emerald-600/20 transition-all flex items-center justify-center gap-2 cursor-pointer"
                            >
                                {sendingReminder ? (
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                    <>
                                        {reminderMode === 'live_track' ? <Truck className="w-4 h-4" /> : <Send className="w-3.5 h-3.5" />}
                                        <span>
                                            {reminderMode === 'live_track'
                                                ? t('planning.send_live_track_btn', 'Envoyer le suivi live')
                                                : t('planning.send_reminder_btn', 'Envoyer le rappel')}
                                        </span>
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
            <DateMismatchGuardModal
                open={Boolean(dateMismatchGuard)}
                wo={reminderModalOrder}
                mismatch={dateMismatchGuard}
                busy={sendingReminder || reschedulingFromGuard}
                onCancel={() => setDateMismatchGuard(null)}
                onSendAnyway={async () => {
                    setDateMismatchGuard(null);
                    await executeSendReminder();
                }}
                onReschedule={handleRescheduleFromGuard}
            />
        </div>
        </div>
        </div>
        </>
    );
}
