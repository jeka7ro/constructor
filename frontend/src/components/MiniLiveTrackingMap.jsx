import React, { useState, useEffect, useRef, useCallback } from 'react'
import { MapContainer, TileLayer, Marker, Popup, useMap } from 'react-leaflet'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'
import { useTenantStore } from '../store/tenantStore'
import 'leaflet/dist/leaflet.css'
import L from 'leaflet'
import { Clock, Gauge, RefreshCw, Radio, CloudRain, Wind, Box, Eye, ClipboardList, ExternalLink, X, Navigation, CloudSun, Layers } from 'lucide-react'
import { Expand, Shrink, Truck } from 'lucide-react'
import { LiveMapWeatherOverlay, WEATHER_STATIONS_24 } from '../utils/liveWeatherCanvas.jsx'
import EuroPlate from './EuroPlate'

function computeBearingDeg(lat1, lon1, lat2, lon2) {
    if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
    const phi1 = (parseFloat(lat1) * Math.PI) / 180;
    const phi2 = (parseFloat(lat2) * Math.PI) / 180;
    const dLon = ((parseFloat(lon2) - parseFloat(lon1)) * Math.PI) / 180;
    if (isNaN(phi1) || isNaN(phi2) || isNaN(dLon)) return null;
    const y = Math.sin(dLon) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
    const brng = (Math.atan2(y, x) * 180) / Math.PI;
    return Math.round((brng + 360) % 360);
}

function formatCardinalDirection(deg) {
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
    const idx = Math.round((((Number(deg) || 0) % 360) + 360) % 360 / 45) % 8;
    return dirs[idx];
}

function getBelgiumDateTime() {
    try {
        const parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Europe/Brussels',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).formatToParts(new Date());
        const map = {};
        parts.forEach(p => { map[p.type] = p.value; });
        return {
            todayStr: `${map.year}-${map.month}-${map.day}`,
            nowHm: `${map.hour}:${map.minute}`,
        };
    } catch (_) {
        const now = new Date();
        return {
            todayStr: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
            nowHm: now.toTimeString().slice(0, 5),
        };
    }
}

function haversineKm(lat1, lon1, lat2, lon2) {
    if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return 999999;
    const la1 = parseFloat(lat1), lo1 = parseFloat(lon1), la2 = parseFloat(lat2), lo2 = parseFloat(lon2);
    if (isNaN(la1) || isNaN(lo1) || isNaN(la2) || isNaN(lo2)) return 999999;
    const R = 6371;
    const dLat = ((la2 - la1) * Math.PI) / 180;
    const dLon = ((lo2 - lo1) * Math.PI) / 180;
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos((la1 * Math.PI) / 180) * Math.cos((la2 * Math.PI) / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Prevent React 18 / Vite HMR "Map container is already initialized" crash
if (L?.Map?.prototype && !L.Map.prototype.__safeInitPatched) {
    const origInitContainer = L.Map.prototype._initContainer;
    L.Map.prototype._initContainer = function (id) {
        const container = typeof id === 'string' ? document.getElementById(id) : id;
        if (container && container._leaflet_id) {
            container._leaflet_id = null;
            container.innerHTML = '';
        }
        return origInitContainer.call(this, id);
    };
    L.Map.prototype.__safeInitPatched = true;
}

function SoloVehicleAutoFocus({ soloVehicle, markerRefs, lastToggleTsRef }) {
    const map = useMap();
    const appliedIdRef = useRef(null);

    useEffect(() => {
        if (!map || !soloVehicle || soloVehicle.lat == null || soloVehicle.lng == null) return;
        const vid = String(soloVehicle.id);
        if (appliedIdRef.current === vid) return;
        appliedIdRef.current = vid;
        lastToggleTsRef.current = Date.now();
        try {
            map.invalidateSize({ animate: false });
            map.setView([Number(soloVehicle.lat), Number(soloVehicle.lng)], 16, { animate: false });
            setTimeout(() => {
                try {
                    const mk = markerRefs.current?.[soloVehicle.id];
                    if (mk?.openPopup) mk.openPopup();
                } catch (_) {}
            }, 300);
        } catch (_) {}
    }, [map, soloVehicle, markerRefs, lastToggleTsRef]);

    return null;
}

function FitBounds({ vehicles, isMapFull, focusedVehicleId }) {
    const map = useMap();
    const vehiclesRef = useRef(vehicles);
    vehiclesRef.current = vehicles;
    const focusedRef = useRef(focusedVehicleId);
    focusedRef.current = focusedVehicleId;

    const fitBelgiumView = useCallback((fullMode) => {
        const list = vehiclesRef.current || [];
        if (!map || list.length === 0 || focusedRef.current) return;
        try {
            map.invalidateSize({ animate: false });
            // Filter to vehicles inside Belgium operational area (with fallback to all vehicles)
            const beVehicles = list.filter(
                v => v.lat != null && v.lng != null && v.lat >= 49.4 && v.lat <= 51.6 && v.lng >= 2.5 && v.lng <= 6.5
            );
            const targetList = beVehicles.length > 0 ? beVehicles : list.filter(v => v.lat != null && v.lng != null);
            if (targetList.length === 0) return;

            const pts = targetList.map(v => [Number(v.lat), Number(v.lng)]);
            // Ensure minimum Belgian regional framing if all trucks are at the exact same spot
            if (pts.length === 1) {
                pts.push([pts[0][0] + 0.18, pts[0][1] + 0.25]);
                pts.push([pts[0][0] - 0.18, pts[0][1] - 0.25]);
            }
            const bounds = L.latLngBounds(pts);
            map.fitBounds(bounds, {
                paddingTopLeft: fullMode ? [370, 75] : [235, 24],
                paddingBottomRight: fullMode ? [430, 75] : [265, 24],
                maxZoom: fullMode ? 12 : 11,
                animate: false,
            });
        } catch (_) {}
    }, [map]);

    useEffect(() => {
        if (vehicles.length === 0) return;
        fitBelgiumView(isMapFull);
        const t1 = setTimeout(() => fitBelgiumView(isMapFull), 120);
        const t2 = setTimeout(() => fitBelgiumView(isMapFull), 340);
        return () => {
            clearTimeout(t1);
            clearTimeout(t2);
            try { map.stop(); } catch (_) { }
        };
    }, [vehicles.length, isMapFull, fitBelgiumView, map]);

    return null;
}

function secondsAgo(dateStr) {
    if (!dateStr) return null;
    const d = new Date(dateStr);
    return Math.floor((Date.now() - d.getTime()) / 1000);
}

function formatLastSeen(dateStr, t) {
    const secs = secondsAgo(dateStr);
    if (secs === null) return '—';
    if (secs < 60) return t ? t('live.ago_sec', 'il y a {{count}}s', { count: secs }) : `il y a ${secs}s`;
    if (secs < 3600) return t ? t('live.ago_min', 'il y a {{count}}min', { count: Math.floor(secs / 60) }) : `il y a ${Math.floor(secs / 60)}min`;
    return t ? t('live.ago_h', 'il y a {{count}}h', { count: Math.floor(secs / 3600) }) : `il y a ${Math.floor(secs / 3600)}h`;
}

function computeVehiclePixelOffsets(vehicles, zoom = 8, isMapFull = false) {
    const scale = (256 * Math.pow(2, zoom)) / 360;
    const cosLat = Math.cos((50.85 * Math.PI) / 180);
    const mult = isMapFull ? 1.28 : 1;
    const PILL_W = Math.round(116 * mult);
    const PILL_H = Math.round(30 * mult);
    const stepY = Math.round(31 * mult);
    const stepX = Math.round(118 * mult);
    const candidates = [
        [0, 0],
        [0, -stepY],
        [0, stepY],
        [0, -stepY * 2],
        [0, stepY * 2],
        [stepX, 0],
        [-stepX, 0],
        [stepX, -stepY],
        [-stepX, -stepY],
        [stepX, stepY],
        [-stepX, stepY],
        [0, -stepY * 3],
        [0, stepY * 3],
    ];
    const placed = [];
    const offsets = {};

    vehicles.forEach(v => {
        if (v.lat == null || v.lng == null) {
            offsets[v.id] = [0, 0];
            return;
        }
        const px = v.lng * scale;
        const py = (-v.lat / cosLat) * scale;

        let chosen = [0, 0];
        for (const [ox, oy] of candidates) {
            const box = {
                x1: px + ox - PILL_W / 2,
                y1: py + oy - PILL_H / 2,
                x2: px + ox + PILL_W / 2,
                y2: py + oy + PILL_H / 2,
            };
            const collides = placed.some(
                b => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
            );
            if (!collides) {
                chosen = [ox, oy];
                placed.push(box);
                break;
            }
        }
        offsets[v.id] = chosen;
    });

    return offsets;
}

function createVehicleIcon(color, name, avatarUrl, vehicleType, speed, offset = [0, 0], isMapFull = false) {
    const cleanName = (name || 'Camion').replace(/\s*\([^)]*\)/g, '').trim();
    const shortName = cleanName.length > 14 ? cleanName.substring(0, 14) + '…' : cleanName;
    const apiBaseUrl = 'http://davidechape.localhost:5678';
    const fullAvatarUrl = avatarUrl ? (avatarUrl.startsWith('http') ? avatarUrl : `${apiBaseUrl}${avatarUrl}`) : null;
    const themeColor = color || '#3b82f6';
    const spd = speed != null ? Math.round(Number(speed)) : 0;
    const [ox, oy] = offset;
    const scaleCss = isMapFull ? ' scale(1.26)' : '';

    const vType = (vehicleType || '').toLowerCase();

    const truckSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M10 17h4V5H2v12h3"/><path d="M20 17h2v-3.34a4 4 0 0 0-1.17-2.83L19 9h-5v8h2"/><circle cx="7.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></svg>`;
    const chapeSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M10 17h4V5H2v12h3"/><path d="M20 17h2v-3.34a4 4 0 0 0-1.17-2.83L19 9h-5v8h2"/><circle cx="7.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/><rect x="2" y="7" width="8" height="6" rx="2" fill="white" opacity="0.3"/></svg>`;
    const mixerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M10 17h4V5H2v12h3"/><path d="M20 17h2v-3.34a4 4 0 0 0-1.17-2.83L19 9h-5v8h2"/><circle cx="7.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/><path d="M2 13 l6 -7 l2 2 l-6 7 z" fill="white" opacity="0.4"/></svg>`;
    const camionGrueSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M10 17h4V5H2v12h3"/><path d="M20 17h2v-3.34a4 4 0 0 0-1.17-2.83L19 9h-5v8h2"/><circle cx="7.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/><path d="M10 13 L3 4 L5 3 L12 11" fill="white" opacity="0.8"/></svg>`;
    const craneSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"/><path d="M7 21v-4"/><path d="M17 21v-4"/><path d="M12 17V3l-7 4"/><path d="M12 10l5 3"/></svg>`;

    let selectedSvg = truckSvg;
    if (vType.includes('chape')) selectedSvg = chapeSvg;
    else if (vType.includes('beton') || vType.includes('toupie')) selectedSvg = mixerSvg;
    else if (vType.includes('grue') && vType.includes('camion')) selectedSvg = camionGrueSvg;
    else if (vType.includes('grue')) selectedSvg = craneSvg;

    const badgeVisual = fullAvatarUrl
        ? `<img src="${fullAvatarUrl}" style="width:22px;height:22px;border-radius:50%;object-fit:cover;border:1.5px solid ${themeColor};flex-shrink:0;" />`
        : `<span style="width:22px;height:22px;border-radius:50%;background-color:${themeColor};border:1.5px solid rgba(255,255,255,0.85);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;box-shadow:0 1px 4px rgba(0,0,0,0.3);">${selectedSvg}</span>`;

    const speedHtml = spd > 0
        ? `<span style="color:#38bdf8;font-weight:900;margin-left:2px;">${spd} km/h</span>`
        : `<span style="width:6px;height:6px;border-radius:50%;background:${themeColor};display:inline-block;margin-left:2px;"></span>`;

    const pillHtml = `<div class="tms-weather-hud-glass tabular-nums" style="display:inline-flex;align-items:center;gap:6px;padding:3px 10px 3px 4px;border-radius:999px;background:linear-gradient(160deg,rgba(15,23,42,0.88) 0%,rgba(9,23,46,0.92) 100%);backdrop-filter:blur(14px) saturate(180%);-webkit-backdrop-filter:blur(14px) saturate(180%);border:1.5px solid rgba(255,255,255,0.28);color:#ffffff;font-size:11px;font-weight:800;white-space:nowrap;box-shadow:0 6px 18px -4px rgba(2,6,23,0.55),inset 0 1px 0 rgba(255,255,255,0.22);transform:translate(calc(-50% + ${ox}px),calc(-50% + ${oy}px))${scaleCss};cursor:pointer;">
        ${badgeVisual}
        <span style="letter-spacing:-0.01em;">${shortName}</span>
        ${speedHtml}
    </div>`;

    return L.divIcon({
        html: pillHtml,
        className: '',
        iconSize: [0, 0],
        iconAnchor: [0, 0],
        popupAnchor: [ox, oy - 16],
    });
}

function ZoomTracker({ onZoomChange, onMapBackgroundClick }) {
    const map = useMap();
    const clickCbRef = useRef(onMapBackgroundClick);
    clickCbRef.current = onMapBackgroundClick;

    useEffect(() => {
        if (!map) return;
        const update = () => onZoomChange(map.getZoom());
        const handleMapClick = () => {
            if (clickCbRef.current) clickCbRef.current();
        };
        update();
        map.on('zoomend', update);
        map.on('click', handleMapClick);
        return () => {
            try {
                map.off('zoomend', update);
                map.off('click', handleMapClick);
            } catch (_) { }
        };
    }, [map, onZoomChange]);
    return null;
}

const POLL_INTERVAL = 15000;

function extractShortCity(address) {
    if (!address) return '';
    const parts = address.split(',').map(p => p.trim()).filter(Boolean);
    const zipPart = parts.find(p => /\b\d{4,6}\b/.test(p));
    if (zipPart) {
        return zipPart.replace(/\d+/g, '').replace(/\s+/g, ' ').trim() || zipPart;
    }
    const noDigitPart = parts.find(p => !/\d/.test(p) && !/^(belgique|belgie|belgië|belgium|belgia)$/i.test(p));
    const chosen = noDigitPart || parts[0];
    return chosen.replace(/\d+/g, '').replace(/\s+/g, ' ').trim() || chosen;
}

const EMPTY_ARRAY = [];

function SpeedLimitSign({ limit, speed, size = 'sm', title = '' }) {
    if (limit == null) return null;
    const isOver = speed != null && Math.round(Number(speed)) > Number(limit) + 3;
    const dims = size === 'xs'
        ? 'w-6 h-6 border-[2.5px] text-[10px]'
        : 'w-7 h-7 border-[3px] text-[11px]';
    return (
        <span
            title={title}
            aria-label={title || `${limit} km/h`}
            className={`inline-flex items-center justify-center rounded-full bg-white text-slate-950 font-black leading-none border-red-600 shadow-xs tabular-nums select-none shrink-0 ${dims} ${isOver ? 'ring-2 ring-red-500/50' : ''}`}
        >
            {limit}
        </span>
    );
}

export default function MiniLiveTrackingMap({ workOrders: propWorkOrders = EMPTY_ARRAY, teams: propTeams = EMPTY_ARRAY }) {
    const { t } = useTranslation();
    const tenant = useTenantStore(s => s.tenant);
    const isDavideChape = !tenant || (tenant?.slug || '').toLowerCase().includes('davide') || (tenant?.name || '').toLowerCase().includes('davide');
    const [fetchedWorkOrders, setFetchedWorkOrders] = useState([]);
    const [fetchedTeams, setFetchedTeams] = useState([]);
    const workOrders = (Array.isArray(propWorkOrders) && propWorkOrders.length > 0) ? propWorkOrders : fetchedWorkOrders;
    const teams = (Array.isArray(propTeams) && propTeams.length > 0) ? propTeams : fetchedTeams;
    const [vehicles, setVehicles] = useState([]);
    const [mapZoom, setMapZoom] = useState(8);
    const [sandStations, setSandStations] = useState([]);
    const [showSandStations, setShowSandStations] = useState(() => {
        const saved = localStorage.getItem('minilivetracking_nisip_toggle');
        return saved ? JSON.parse(saved) : true;
    });
    const [showLegend, setShowLegend] = useState(() => {
        if (typeof window !== 'undefined' && window.innerWidth < 768) return false;
        const saved = localStorage.getItem('minilivetracking_legend_toggle');
        return saved ? JSON.parse(saved) : true;
    });
    const [showWeatherCard, setShowWeatherCard] = useState(() => {
        if (typeof window !== 'undefined' && window.innerWidth < 768) return false;
        const saved = localStorage.getItem('minilivetracking_weather_toggle');
        return saved ? JSON.parse(saved) : true;
    });
    const [showRadarFx, setShowRadarFx] = useState(() => {
        const saved = localStorage.getItem('minilivetracking_radar_toggle');
        return saved ? JSON.parse(saved) : true;
    });
    const [loading, setLoading] = useState(true);
    const [connected, setConnected] = useState(true);
    const [isMapFull, setIsMapFull] = useState(false);
    const [isSatellite3D, setIsSatellite3D] = useState(() => {
        try {
            const saved = localStorage.getItem('minilivetracking_3d_toggle');
            return saved ? JSON.parse(saved) : false;
        } catch (_) {
            return false;
        }
    });
    const initialUrlVehicleId = typeof window !== 'undefined'
        ? (new URLSearchParams(window.location.search).get('vehicle') || null)
        : null;
    const [soloVehicleId, setSoloVehicleId] = useState(initialUrlVehicleId);
    const [streetViewVehicle, setStreetViewVehicle] = useState(null);
    const [svState, setSvState] = useState({ status: 'idle', lat: null, lng: null, heading: 0, distMeters: 0, forcedMode: null });
    const svLastKeyRef = useRef(null);
    const [focusedVehicleId, setFocusedVehicleId] = useState(initialUrlVehicleId);
    const [speedLimitsById, setSpeedLimitsById] = useState({});
    const focusedVehicleIdRef = useRef(initialUrlVehicleId);
    const previousViewRef = useRef(null);
    const lastToggleTsRef = useRef(0);
    const prevVehicleCoordsRef = useRef({});
    const lastSpeedLimitReqRef = useRef({});
    const mapRef = useRef(null);
    const markerRefs = useRef({});
    const containerRef = useRef(null);
    const intervalRef = useRef(null);

    const fetchSpeedLimitForVehicle = useCallback(async (v) => {
        if (!v || v.id == null || v.lat == null || v.lng == null) return;
        if (Number(v.speed || 0) < 5) return;
        const now = Date.now();
        const prev = lastSpeedLimitReqRef.current[v.id];
        if (prev) {
            const movedKm = haversineKm(prev.lat, prev.lng, v.lat, v.lng);
            if (now - prev.ts < 10000 && movedKm < 0.08) return;
            if (now - prev.ts < 60000 && movedKm < 0.04) return;
        }
        lastSpeedLimitReqRef.current[v.id] = { lat: v.lat, lng: v.lng, ts: now };
        try {
            const res = await api.get('/admin/vehicles/speed-limit', {
                params: { lat: v.lat, lng: v.lng }
            });
            if (res?.data) {
                setSpeedLimitsById(curr => ({ ...curr, [v.id]: res.data }));
            }
        } catch (_) {
            // Silent fallback — never disrupt live tracking UI
        }
    }, []);

    const restorePreviousView = useCallback(() => {
        const map = mapRef.current;
        if (!map) return;
        try { map.closePopup(); } catch (_) { }
        if (previousViewRef.current) {
            const { center: prevCenter, zoom: prevZoom } = previousViewRef.current;
            map.flyTo(prevCenter, prevZoom, { animate: true, duration: 1.1 });
        } else if (vehicles.length > 0) {
            const bounds = L.latLngBounds(vehicles.map(v => [v.lat, v.lng]));
            map.fitBounds(bounds, { padding: [20, 20], maxZoom: 14, animate: true });
        }
        previousViewRef.current = null;
        focusedVehicleIdRef.current = null;
        setFocusedVehicleId(null);
    }, [vehicles]);

    const handleVehicleToggleZoom = useCallback((v, markerInstance = null) => {
        const map = mapRef.current;
        if (!map || v?.lat == null || v?.lng == null) return;
        lastToggleTsRef.current = Date.now();

        if (String(focusedVehicleIdRef.current) === String(v.id)) {
            if (markerInstance?.closePopup) {
                setTimeout(() => { try { markerInstance.closePopup(); } catch (_) { } }, 10);
            }
            restorePreviousView();
            return;
        }

        if (!previousViewRef.current) {
            const c = map.getCenter();
            previousViewRef.current = {
                center: [c.lat, c.lng],
                zoom: map.getZoom(),
            };
        }
        focusedVehicleIdRef.current = v.id;
        setFocusedVehicleId(v.id);
        map.flyTo([v.lat, v.lng], 16, { animate: true, duration: 1.15 });
        const targetMarker = markerInstance || markerRefs.current?.[v.id];
        if (targetMarker?.openPopup) {
            setTimeout(() => {
                try { targetMarker.openPopup(); } catch (_) { }
            }, 150);
        }
    }, [restorePreviousView]);

    const handleExitSoloVehicle = useCallback(() => {
        setSoloVehicleId(null);
        focusedVehicleIdRef.current = null;
        setFocusedVehicleId(null);
        previousViewRef.current = null;
        try {
            const url = new URL(window.location.href);
            url.searchParams.delete('vehicle');
            window.history.replaceState({}, '', url.pathname + url.search + url.hash);
        } catch (_) {}
        const map = mapRef.current;
        if (map && vehicles.length > 0) {
            try {
                map.closePopup();
                const pts = vehicles.filter(v => v.lat != null && v.lng != null).map(v => [Number(v.lat), Number(v.lng)]);
                if (pts.length > 0) {
                    map.fitBounds(L.latLngBounds(pts), { padding: [32, 32], maxZoom: 13, animate: true });
                }
            } catch (_) {}
        }
    }, [vehicles]);

    const handleMapBackgroundClick = useCallback(() => {
        if (soloVehicleId) return; // Stay locked on the requested truck until user clicks "Toată flota"
        if (Date.now() - lastToggleTsRef.current < 250) return;
        if (focusedVehicleIdRef.current !== null) {
            restorePreviousView();
        }
    }, [restorePreviousView, soloVehicleId]);

    const displayedVehicles = soloVehicleId
        ? vehicles.filter(v => String(v.id) === String(soloVehicleId))
        : vehicles;
    const soloVehicleObj = soloVehicleId
        ? (vehicles.find(v => String(v.id) === String(soloVehicleId)) || null)
        : null;

    // Live Follow Mode: Keep the selected driver centered on the map and in Street View as their GPS position and direction update
    useEffect(() => {
        setStreetViewVehicle(prev => {
            if (!prev) return null;
            const updated = vehicles.find(v => String(v.id) === String(prev.id));
            return updated || prev;
        });

        const map = mapRef.current;
        if (!map || !focusedVehicleId) return;
        const focusedVeh = vehicles.find(v => String(v.id) === String(focusedVehicleId));
        if (!focusedVeh || focusedVeh.lat == null || focusedVeh.lng == null) return;
        if (Number(focusedVeh.speed || 0) >= 5) {
            fetchSpeedLimitForVehicle(focusedVeh);
        }
        const nextLat = Number(focusedVeh.lat);
        const nextLng = Number(focusedVeh.lng);
        if (isNaN(nextLat) || isNaN(nextLng)) return;

        // Avoid interrupting the initial zoom-in animation right on click
        if (Date.now() - lastToggleTsRef.current > 1200) {
            map.panTo([nextLat, nextLng], { animate: true, duration: 0.85 });
        }
    }, [vehicles, focusedVehicleId, fetchSpeedLimitForVehicle]);

    const getNearestLocalityName = useCallback((lat, lng) => {
        if (lat == null || lng == null) return '';
        let bestName = '';
        let bestKm = 999999;

        // 1. Check today's work orders cities
        if (Array.isArray(workOrders)) {
            for (const wo of workOrders) {
                const wLat = wo.site_latitude || wo.site_lat;
                const wLng = wo.site_longitude || wo.site_lng;
                const d = haversineKm(lat, lng, wLat, wLng);
                if (d < bestKm) {
                    const c = extractShortCity(wo.site_address);
                    if (c) {
                        bestKm = d;
                        bestName = c;
                    }
                }
            }
        }
        // 2. Check sand stations
        if (Array.isArray(sandStations)) {
            for (const s of sandStations) {
                const d = haversineKm(lat, lng, s.latitude, s.longitude);
                if (d < bestKm) {
                    const c = extractShortCity(s.address) || s.name;
                    if (c) {
                        bestKm = d;
                        bestName = c;
                    }
                }
            }
        }
        // 3. Check 24 Belgian/European weather stations
        if (Array.isArray(WEATHER_STATIONS_24)) {
            for (const st of WEATHER_STATIONS_24) {
                const d = haversineKm(lat, lng, st.lat, st.lng);
                if (d < bestKm) {
                    bestKm = d;
                    bestName = st.name;
                }
            }
        }
        return bestKm < 60 ? bestName : '';
    }, [workOrders, sandStations]);

    const getSyncedPlanningJob = useCallback((v) => {
        const { todayStr, nowHm } = getBelgiumDateTime();

        // 1. Live frontend sync with Planning calendar state (Belgium Time + Truck GPS Position)
        if (Array.isArray(workOrders) && workOrders.length > 0) {
            const cleanVName = (v.name || '').replace(/^echipa\s*/i, '').trim().toLowerCase();
            const matchedTeam = Array.isArray(teams)
                ? teams.find(tm =>
                    (v.team_id && String(tm.id) === String(v.team_id)) ||
                    (tm.name || '').replace(/^echipa\s*/i, '').trim().toLowerCase() === cleanVName ||
                    (v.team_color && tm.color && tm.color.toLowerCase() === v.team_color.toLowerCase())
                )
                : null;
            const targetTeamId = matchedTeam?.id || v.team_id;
            const targetTeamColor = (matchedTeam?.color || v.team_color || '').toLowerCase();

            const allTodayOrders = workOrders.filter(wo => {
                const dStr = (wo.start_date || wo.deadline_date || '').split('T')[0];
                return dStr === todayStr && !['cancelled', 'pending'].includes(wo.status);
            });

            const todayTeamOrders = allTodayOrders
                .filter(wo => {
                    const woTeamId = wo.assigned_team_id || wo.team?.id;
                    const woTeamColor = (wo.team?.color || wo.assigned_team_color || '').toLowerCase();
                    const woTeamName = (wo.team?.name || wo.assigned_team_name || '').replace(/^echipa\s*/i, '').trim().toLowerCase();
                    if (targetTeamId && woTeamId && String(woTeamId) === String(targetTeamId)) return true;
                    if (cleanVName && woTeamName && woTeamName === cleanVName) return true;
                    if (targetTeamColor && woTeamColor && woTeamColor === targetTeamColor) return true;
                    return false;
                })
                .sort((a, b) => (a.start_time || '07:00').localeCompare(b.start_time || '07:00'));

            let chosen = null;

            if (todayTeamOrders.length > 0) {
                const activePool = todayTeamOrders.filter(w => w.status !== 'completed');
                const pool = activePool.length > 0 ? activePool : todayTeamOrders;

                // Priority A: Check live GPS proximity — if the truck is physically at/near one of its today's jobs (< 1.2 km), pick that exact job!
                let closestByGps = null;
                let closestKm = 999999;
                for (const cand of pool) {
                    const dKm = haversineKm(v.lat, v.lng, cand.site_latitude || cand.site_lat, cand.site_longitude || cand.site_lng);
                    if (dKm < closestKm) {
                        closestKm = dKm;
                        closestByGps = cand;
                    }
                }

                if (closestByGps && closestKm <= 1.0) {
                    chosen = closestByGps;
                } else if (closestByGps) {
                    // Priority B: Pick nearest active today job by GPS coordinates (ignoring planning start_time)
                    chosen = closestByGps;
                } else {
                    chosen = pool[0];
                }

                const vols = Array.isArray(chosen.volumes) ? chosen.volumes : [];
                const surf = vols.reduce((s, x) => s + (parseFloat(x.quantity) || 0), 0) || parseFloat(chosen.surface_area || chosen.surface || 0) || 0;
                const dToSite = haversineKm(v.lat, v.lng, chosen.site_latitude || chosen.site_lat, chosen.site_longitude || chosen.site_lng);
                const backendPres = (v.current_work_order && String(v.current_work_order.id) === String(chosen.id))
                    ? v.current_work_order.presence_state
                    : null;
                return {
                    id: chosen.id,
                    client_name: (chosen.client_name && chosen.client_name !== 'None') ? chosen.client_name : chosen.title,
                    site_address: chosen.site_address || '',
                    start_time: (chosen.start_time || '07:00').slice(0, 5),
                    surface_m2: surf > 0 ? Math.round(surf) : null,
                    status: chosen.status,
                    total_today: todayTeamOrders.length,
                    truck_to_site_km: dToSite < 5000 ? Math.round(dToSite * 10) / 10 : null,
                    estimated_road_km: dToSite < 5000 ? Math.round(dToSite * 1.2 * 10) / 10 : null,
                    is_at_site: dToSite <= 1.0,
                    presence_state: backendPres,
                };
            }

            // Priority C: Even if a vehicle (e.g. Grue Ionel / Grue Alexei) has no team orders assigned in calendar today,
            // check if its live GPS position is physically at one of today's active work sites (<= 1.0 km)!
            let physicalSite = null;
            let physicalSiteKm = 999999;
            for (const cand of allTodayOrders) {
                const dKm = haversineKm(v.lat, v.lng, cand.site_latitude || cand.site_lat, cand.site_longitude || cand.site_lng);
                if (dKm < physicalSiteKm) {
                    physicalSiteKm = dKm;
                    physicalSite = cand;
                }
            }
            if (physicalSite && physicalSiteKm <= 1.0) {
                const vols = Array.isArray(physicalSite.volumes) ? physicalSite.volumes : [];
                const surf = vols.reduce((s, x) => s + (parseFloat(x.quantity) || 0), 0) || parseFloat(physicalSite.surface_area || physicalSite.surface || 0) || 0;
                return {
                    id: physicalSite.id,
                    client_name: (physicalSite.client_name && physicalSite.client_name !== 'None') ? physicalSite.client_name : physicalSite.title,
                    site_address: physicalSite.site_address || '',
                    start_time: (physicalSite.start_time || '07:00').slice(0, 5),
                    surface_m2: surf > 0 ? Math.round(surf) : null,
                    status: physicalSite.status,
                    total_today: 1,
                    truck_to_site_km: Math.round(physicalSiteKm * 10) / 10,
                    estimated_road_km: Math.round(physicalSiteKm * 1.2 * 10) / 10,
                    is_at_site: true,
                };
            }
        }
        // 2. Fallback to backend current_work_order from /admin/vehicles/live
        return v.current_work_order || null;
    }, [workOrders, teams]);

    useEffect(() => {
        localStorage.setItem('minilivetracking_nisip_toggle', JSON.stringify(showSandStations));
    }, [showSandStations]);

    useEffect(() => {
        localStorage.setItem('minilivetracking_legend_toggle', JSON.stringify(showLegend));
    }, [showLegend]);

    useEffect(() => {
        localStorage.setItem('minilivetracking_weather_toggle', JSON.stringify(showWeatherCard));
    }, [showWeatherCard]);

    useEffect(() => {
        localStorage.setItem('minilivetracking_radar_toggle', JSON.stringify(showRadarFx));
    }, [showRadarFx]);

    useEffect(() => {
        localStorage.setItem('minilivetracking_3d_toggle', JSON.stringify(isSatellite3D));
    }, [isSatellite3D]);

    useEffect(() => {
        if (!isDavideChape) return;
        api.get('/admin/logistics/sand-stations')
            .then(res => {
                if (res.data) setSandStations(res.data);
            })
            .catch(() => {});
    }, [isDavideChape]);

    const hasPropPlanningContext =
        Array.isArray(propWorkOrders) && propWorkOrders.length > 0 &&
        Array.isArray(propTeams) && propTeams.length > 0;

    useEffect(() => {
        if (hasPropPlanningContext) {
            return;
        }
        let cancelled = false;
        let teamsLoaded = false;
        const loadPlanningContext = async () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            try {
                const { todayStr } = getBelgiumDateTime();
                // Include 3 days prior so multi-day jobs still active today are matched cleanly
                const startDt = new Date(todayStr + 'T12:00:00Z');
                startDt.setUTCDate(startDt.getUTCDate() - 3);
                const startStr = startDt.toISOString().split('T')[0];
                const reqs = [
                    api.get(`/admin/work-orders?start_date=${startStr}&end_date=${todayStr}&slim=true`)
                ];
                if (!teamsLoaded) {
                    reqs.push(api.get('/admin/teams/'));
                }
                const [woRes, teamRes] = await Promise.all(reqs);
                if (!cancelled) {
                    const woList = Array.isArray(woRes.data) ? woRes.data : (woRes.data?.items || []);
                    setFetchedWorkOrders(woList);
                    if (teamRes && Array.isArray(teamRes.data)) {
                        setFetchedTeams(teamRes.data);
                        teamsLoaded = true;
                    }
                }
            } catch (_) {}
        };
        loadPlanningContext();
        const ctxTimer = setInterval(loadPlanningContext, 60000);
        return () => {
            cancelled = true;
            clearInterval(ctxTimer);
        };
    }, [hasPropPlanningContext]);

    const fetchLive = useCallback(async () => {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        try {
            const resVehicles = await api.get('/admin/vehicles/live');
            const rawList = resVehicles.data || [];
            const prevMap = prevVehicleCoordsRef.current;
            const enrichedList = rawList.map(v => {
                const prev = prevMap[v.id];
                let heading = v.heading != null ? Number(v.heading) : 0;
                if (prev && v.lat != null && v.lng != null) {
                    const distMovedKm = haversineKm(prev.lat, prev.lng, v.lat, v.lng);
                    if (distMovedKm >= 0.004) {
                        const calcBrng = computeBearingDeg(prev.lat, prev.lng, v.lat, v.lng);
                        if (calcBrng !== null && (!heading || distMovedKm >= 0.006)) {
                            heading = calcBrng;
                        }
                        prevMap[v.id] = { lat: v.lat, lng: v.lng, heading };
                    } else if (!heading && prev.heading != null) {
                        heading = prev.heading;
                    }
                } else if (v.lat != null && v.lng != null) {
                    prevMap[v.id] = { lat: v.lat, lng: v.lng, heading };
                }
                return { ...v, heading };
            });
            setVehicles(enrichedList);
            setConnected(true);
        } catch (e) {
            setConnected(false);
        } finally {
            setLoading(false);
        }
    }, []);

    // Smart Street View lookup (60m -> 350m OUTDOOR -> Satellite fallback) — runs ONLY when truck moves > ~11m (0 polling loops)
    const svTruckLat = streetViewVehicle?.lat != null ? Number(streetViewVehicle.lat) : null;
    const svTruckLng = streetViewVehicle?.lng != null ? Number(streetViewVehicle.lng) : null;
    const svTruckHeading = streetViewVehicle ? Math.round(Number(streetViewVehicle.heading) || 0) % 360 : 0;
    const svTruckSpeed = streetViewVehicle ? Number(streetViewVehicle.speed || 0) : 0;
    const svCoordKey = (streetViewVehicle && svTruckLat != null && svTruckLng != null && !isNaN(svTruckLat) && !isNaN(svTruckLng))
        ? `${streetViewVehicle.id}:${svTruckLat.toFixed(4)},${svTruckLng.toFixed(4)}`
        : null;

    useEffect(() => {
        if (!svCoordKey) {
            svLastKeyRef.current = null;
            setSvState({ status: 'idle', lat: null, lng: null, heading: 0, distMeters: 0, forcedMode: null });
            return;
        }
        if (svLastKeyRef.current === svCoordKey) return;
        svLastKeyRef.current = svCoordKey;

        let cancelled = false;
        setSvState(prev => ({
            ...prev,
            status: 'loading',
            forcedMode: prev.forcedMode && svLastKeyRef.current?.startsWith(`${streetViewVehicle.id}:`) ? prev.forcedMode : null,
        }));

        const resolveStreetView = async () => {
            // Wait briefly if Google Maps JS SDK is still finishing async load
            for (let i = 0; i < 15; i++) {
                if (window.google?.maps?.StreetViewService) break;
                await new Promise(r => setTimeout(r, 150));
            }
            if (cancelled) return;

            const gMaps = window.google?.maps;
            if (!gMaps?.StreetViewService) {
                setSvState({ status: 'exact', lat: svTruckLat, lng: svTruckLng, heading: svTruckHeading, distMeters: 0, forcedMode: null });
                return;
            }

            const service = new gMaps.StreetViewService();
            const queryPano = (radius, source) => new Promise((resolve) => {
                try {
                    const req = {
                        location: { lat: svTruckLat, lng: svTruckLng },
                        radius,
                        preference: gMaps.StreetViewPreference?.NEAREST || 'nearest',
                    };
                    if (source) req.source = source;
                    service.getPanorama(req, (data, status) => {
                        if (status === 'OK' && data?.location?.latLng) {
                            resolve({
                                lat: data.location.latLng.lat(),
                                lng: data.location.latLng.lng(),
                            });
                        } else {
                            resolve(null);
                        }
                    });
                } catch (_) {
                    resolve(null);
                }
            });

            const outdoorSrc = gMaps.StreetViewSource?.OUTDOOR || 'outdoor';
            let found = await queryPano(60, outdoorSrc);
            if (!found && !cancelled) found = await queryPano(350, outdoorSrc);
            if (!found && !cancelled) found = await queryPano(350, null);
            if (cancelled) return;

            if (found) {
                const distMeters = Math.round(haversineKm(svTruckLat, svTruckLng, found.lat, found.lng) * 1000);
                const aimAtTruck = distMeters > 20 || svTruckSpeed < 5;
                const viewHeading = aimAtTruck
                    ? (computeBearingDeg(found.lat, found.lng, svTruckLat, svTruckLng) ?? svTruckHeading)
                    : svTruckHeading;
                setSvState(prev => ({
                    status: distMeters > 35 ? 'snapped' : 'exact',
                    lat: found.lat,
                    lng: found.lng,
                    heading: viewHeading,
                    distMeters,
                    forcedMode: prev.forcedMode,
                }));
            } else {
                setSvState(prev => ({
                    status: 'satellite',
                    lat: svTruckLat,
                    lng: svTruckLng,
                    heading: svTruckHeading,
                    distMeters: 0,
                    forcedMode: prev.forcedMode,
                }));
            }
        };

        void resolveStreetView();
        return () => { cancelled = true; };
    }, [svCoordKey]);

    const isActivelyTrackingDriver = Boolean(streetViewVehicle || focusedVehicleId);

    useEffect(() => {
        fetchLive();
        const activePollMs = isActivelyTrackingDriver ? 5000 : POLL_INTERVAL;
        intervalRef.current = setInterval(fetchLive, activePollMs);

        const handleFullscreenChange = () => {
            const activeFs = document.fullscreenElement || document.webkitFullscreenElement;
            const nextFull = Boolean(containerRef.current && activeFs === containerRef.current);
            focusedVehicleIdRef.current = null;
            setFocusedVehicleId(null);
            previousViewRef.current = null;
            setIsMapFull(nextFull);
            setTimeout(() => {
                if (mapRef.current) {
                    mapRef.current.invalidateSize({ animate: false });
                }
            }, 80);
        };
        document.addEventListener('fullscreenchange', handleFullscreenChange);

        return () => {
            clearInterval(intervalRef.current);
            document.removeEventListener('fullscreenchange', handleFullscreenChange);
        };
    }, [fetchLive, isActivelyTrackingDriver]);

    const center = [51.2, 4.4]; // Belgium default

    return (
        <div ref={containerRef} className={`flex flex-col bg-white dark:bg-slate-900 overflow-hidden shadow-sm ${isMapFull ? "tms-map-fullscreen fixed inset-0 z-[9999] rounded-none border-none w-screen h-screen" : "w-full h-full rounded-none md:rounded-xl border-0 md:border border-slate-200 dark:border-slate-700"}`}>
            <div className={`flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800 shrink-0 bg-gradient-to-b from-white to-slate-50/90 dark:from-slate-900 dark:to-slate-900 ${isMapFull ? "px-6 py-3.5" : "px-2.5 py-1.5 md:px-4 md:py-2.5"}`}>
                <h3 className={`font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 md:gap-2.5 uppercase tracking-wide shrink-0 ${isMapFull ? "text-base" : "text-xs md:text-sm"}`}>
                    <span className="relative flex items-center justify-center w-5 h-5 md:w-6 md:h-6 rounded-full bg-blue-50 dark:bg-blue-950/60 border border-blue-200/70 dark:border-blue-800/60">
                        <Radio className={`${isMapFull ? "w-4 h-4" : "w-3 h-3 md:w-3.5 md:h-3.5"} text-blue-600 dark:text-sky-400`} />
                        <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 md:w-2 md:h-2 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-900" />
                    </span>
                    <span className="hidden sm:inline">{t('dashboard.live_tracking', 'LIVE TRACKING')}</span>
                    <span className="sm:hidden">LIVE</span>
                </h3>
                <div className={`flex items-center ${isMapFull ? "gap-3" : "gap-1.5 md:gap-2"}`}>
                    {/* Apple HIG Segmented Control Center Tray for Map Layers — Monochrome / Single Accent, Uniform Button Borders */}
                    <div className="flex items-center gap-1 md:gap-1.5 p-0.5 md:p-1 rounded-full bg-slate-100/95 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/80 shadow-inner">
                        <button
                            type="button"
                            onClick={() => setIsSatellite3D(s => !s)}
                            title="3D / Satellite View"
                            aria-label="3D / Satellite View"
                            className={`w-6 h-6 md:w-7 md:h-7 rounded-full flex items-center justify-center border transition-all cursor-pointer shrink-0 ${
                                isSatellite3D
                                    ? 'bg-sky-600 text-white border-sky-600 shadow-xs'
                                    : 'bg-white dark:bg-slate-900 text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400 border-slate-200/90 dark:border-slate-700 shadow-2xs'
                            }`}
                        >
                            <Box className="w-3 h-3 md:w-3.5 md:h-3.5 shrink-0" />
                        </button>
                        <button
                            type="button"
                            onClick={() => setShowRadarFx(!showRadarFx)}
                            title="Radar Doppler & Vânt Live"
                            aria-label="Radar Doppler & Vânt Live"
                            className={`w-6 h-6 md:w-7 md:h-7 rounded-full flex items-center justify-center border transition-all cursor-pointer shrink-0 ${
                                showRadarFx
                                    ? 'bg-sky-600 text-white border-sky-600 shadow-xs'
                                    : 'bg-white dark:bg-slate-900 text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400 border-slate-200/90 dark:border-slate-700 shadow-2xs'
                            }`}
                        >
                            <Wind className="w-3 h-3 md:w-3.5 md:h-3.5 shrink-0" />
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                const next = !showWeatherCard;
                                setShowWeatherCard(next);
                                if (next && typeof window !== 'undefined' && window.innerWidth < 768) {
                                    setShowLegend(false);
                                }
                            }}
                            title={t('live.weather', 'Météo')}
                            aria-label={t('live.weather', 'Météo')}
                            className={`w-6 h-6 md:w-7 md:h-7 rounded-full flex items-center justify-center border transition-all cursor-pointer shrink-0 ${
                                showWeatherCard
                                    ? 'bg-sky-600 text-white border-sky-600 shadow-xs'
                                    : 'bg-white dark:bg-slate-900 text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400 border-slate-200/90 dark:border-slate-700 shadow-2xs'
                            }`}
                        >
                            <CloudSun className="w-3 h-3 md:w-3.5 md:h-3.5 shrink-0" />
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                const next = !showLegend;
                                setShowLegend(next);
                                if (next && typeof window !== 'undefined' && window.innerWidth < 768) {
                                    setShowWeatherCard(false);
                                }
                            }}
                            title={t('logistics.legend', 'Légende')}
                            aria-label={t('logistics.legend', 'Légende')}
                            className={`w-6 h-6 md:w-7 md:h-7 rounded-full flex items-center justify-center border transition-all cursor-pointer shrink-0 ${
                                showLegend
                                    ? 'bg-sky-600 text-white border-sky-600 shadow-xs'
                                    : 'bg-white dark:bg-slate-900 text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400 border-slate-200/90 dark:border-slate-700 shadow-2xs'
                            }`}
                        >
                            <Truck className="w-3 h-3 md:w-3.5 md:h-3.5 shrink-0" />
                        </button>
                        {isDavideChape && (
                            <button
                                type="button"
                                onClick={() => setShowSandStations(!showSandStations)}
                                title={t('live.sand', 'Sable')}
                                aria-label={t('live.sand', 'Sable')}
                                className={`w-6 h-6 md:w-7 md:h-7 rounded-full flex items-center justify-center border transition-all cursor-pointer shrink-0 ${
                                    showSandStations
                                        ? 'bg-sky-600 text-white border-sky-600 shadow-xs'
                                        : 'bg-white dark:bg-slate-900 text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400 border-slate-200/90 dark:border-slate-700 shadow-2xs'
                                }`}
                            >
                                <Layers className="w-3 h-3 md:w-3.5 md:h-3.5 shrink-0" />
                            </button>
                        )}
                    </div>
                    <span className="text-[11px] md:text-xs font-extrabold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200/80 dark:border-emerald-800/60 px-2 md:px-2.5 py-0.5 rounded-full tabular-nums flex items-center gap-1 whitespace-nowrap shrink-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                        <span>{vehicles.length}</span>
                        <span className="hidden sm:inline">{vehicles.length === 1 ? t("live.active_single", "actif") : t("live.active_plural", "actifs")}</span>
                    </span>
                    <button onClick={() => {
                        if (!document.fullscreenElement) {
                            containerRef.current?.requestFullscreen().catch(err => {
                                console.error(`Error attempting to enable fullscreen: ${err.message}`);
                            });
                        } else {
                            document.exitFullscreen();
                        }
                    }} className="hidden md:flex w-7 h-7 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 items-center justify-center transition-colors border border-slate-200/80 dark:border-slate-700">
                        {isMapFull ? <Shrink className="w-3.5 h-3.5" /> : <Expand className="w-3.5 h-3.5" />}
                    </button>
                    <button onClick={fetchLive} className="w-6 h-6 md:w-7 md:h-7 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center transition-colors border border-slate-200/80 dark:border-slate-700 shrink-0">
                        <RefreshCw className="w-3 h-3 md:w-3.5 md:h-3.5" />
                    </button>
                </div>
            </div>
            <div className="flex-1 relative">
                {loading && (
                    <div className="absolute inset-0 z-[1000] flex items-center justify-center bg-white/50 dark:bg-slate-900/50">
                        <RefreshCw className="w-5 h-5 text-blue-500 animate-spin" />
                    </div>
                )}
                {/* Solo Vehicle Mode Pill — when opened directly from a WhatsApp GPS link (?vehicle=<id>) */}
                {soloVehicleId && (
                    <div className="absolute top-3 left-14 z-[1001] flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-900/90 text-white shadow-lg border border-white/15 backdrop-blur-md">
                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                        <span className="text-[12px] font-extrabold whitespace-nowrap">
                            {soloVehicleObj?.name || t('logistics.solo_truck', 'Camion')}
                        </span>
                        <button
                            type="button"
                            onClick={handleExitSoloVehicle}
                            className="ml-1 px-2.5 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-[11px] font-bold text-white transition-colors cursor-pointer whitespace-nowrap"
                        >
                            {t('logistics.show_all_fleet', 'Toute la flotte')} ({vehicles.length})
                        </button>
                    </div>
                )}

                {/* Floating Legend — Bottom docked on mobile so it never covers zoom controls or map center, top-right on desktop */}
                {showLegend && !soloVehicleId && (
                    <div
                        className="apple-liquid-glass apple-scroll-container absolute z-[1000] max-md:!top-auto max-md:!bottom-2.5 max-md:!left-2.5 max-md:!right-2.5 max-md:w-auto max-md:max-h-[36vh] md:w-68 p-2.5 rounded-2xl pointer-events-auto flex flex-col gap-1 transition-transform duration-150 overflow-y-auto"
                        style={
                            isMapFull
                                ? {
                                      top: '18px',
                                      right: '18px',
                                      transform: 'scale(1.48)',
                                      transformOrigin: 'top right',
                                      maxHeight: 'calc((100vh - 96px) / 1.48)',
                                  }
                                : {
                                      top: '12px',
                                      right: '12px',
                                  }
                        }
                    >
                        <div className="text-[11.5px] font-extrabold uppercase tracking-wider text-slate-900 dark:text-white flex items-center justify-between gap-1.5 pb-0.5">
                            <div className="flex items-center gap-1.5">
                                <Truck className="w-4 h-4 text-blue-600 dark:text-sky-400" /> {t('logistics.legend', 'Légende')} ({vehicles.length})
                            </div>
                        </div>

                        <div className="flex flex-col gap-0.5">
                            {vehicles.map(v => {
                                const isMoving = v.speed > 0;
                                const isFocused = String(focusedVehicleId) === String(v.id);
                                const syncedJob = getSyncedPlanningJob(v);
                                const jobCity = syncedJob ? extractShortCity(syncedJob.site_address) : '';
                                const currentGpsCity = getNearestLocalityName(v.lat, v.lng);
                                const isAtBase = (v.location_text || '').toLowerCase().startsWith('la baz');
                                const statusLabel = isMoving
                                    ? `${Math.round(v.speed)} km/h${currentGpsCity ? ` · ${currentGpsCity}` : ''}`
                                    : isAtBase
                                        ? v.location_text
                                        : syncedJob?.is_at_site
                                            ? `${t('live.stopped', "À l'arrêt")} · ${jobCity || currentGpsCity}`
                                            : `${t('live.stopped', "À l'arrêt")}${currentGpsCity ? ` · ${currentGpsCity}` : ''}`;

                                return (
                                    <div key={v.id} className={`flex flex-col gap-0.5 border-t border-slate-100 dark:border-slate-800/80 py-1 px-1.5 -mx-1 first:border-0 first:pt-0.5 cursor-pointer transition-colors rounded-lg ${isFocused ? 'bg-blue-50/95 dark:bg-sky-950/60 ring-1 ring-blue-400/60 dark:ring-sky-500/50' : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'}`} onClick={() => {
                                        handleVehicleToggleZoom(v);
                                    }}>
                                        <div className="flex items-center justify-between gap-1.5 min-w-0">
                                            <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                                <div className="w-2.5 h-2.5 rounded-full shadow-xs shrink-0 border border-white/60" style={{ backgroundColor: v.team_color }}></div>
                                                <span className="text-[12.5px] font-extrabold text-slate-950 dark:text-white shrink-0" title={v.name}>{v.name}</span>
                                                {v.plate_number && v.plate_number !== 'NN' && (
                                                    <EuroPlate number={v.plate_number} country="B" size="xs" />
                                                )}
                                                <span className="text-slate-300 dark:text-slate-600 text-[11px] shrink-0">·</span>
                                                <span className={`text-[11px] font-semibold truncate ${isMoving ? 'text-sky-600 dark:text-sky-400' : 'text-slate-600 dark:text-slate-300 italic'}`}>
                                                    {statusLabel}
                                                </span>
                                            </div>
                                            {v.distance_today != null && (
                                                <span className="text-[11px] font-extrabold text-slate-900 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded tabular-nums shrink-0">
                                                    {v.distance_today}km
                                                </span>
                                            )}
                                        </div>
                                        {syncedJob && (
                                            <div
                                                className="flex items-center justify-between gap-1.5 bg-blue-50/80 dark:bg-slate-800/90 border border-blue-200/60 dark:border-slate-700 px-1.5 py-0.5 rounded-md text-[11px] leading-tight ml-4"
                                                title={`${syncedJob.start_time} · ${syncedJob.client_name}${syncedJob.site_address ? ` — ${syncedJob.site_address}` : ''}${syncedJob.surface_m2 ? ` (${syncedJob.surface_m2}m²)` : ''}`}
                                            >
                                                <div className="flex items-center gap-1 min-w-0 flex-1 truncate">
                                                    <span className="font-black text-blue-700 dark:text-sky-400 shrink-0 tabular-nums">{syncedJob.start_time}</span>
                                                    <span className="text-slate-400 shrink-0">·</span>
                                                    <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                                                        {syncedJob.client_name}{jobCity ? ` · ${jobCity}` : ''}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-1 shrink-0">
                                                    {syncedJob.is_at_site ? (
                                                        <span
                                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-extrabold text-[9.5px] leading-none whitespace-nowrap"
                                                            title={t('live.at_site_now', 'Sur place (GPS ≤ 1 km)')}
                                                        >
                                                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                                            {t('live.on_site', 'Sur place')}
                                                        </span>
                                                    ) : syncedJob.presence_state === 'departed' ? (
                                                        <span
                                                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border border-emerald-600/30 font-extrabold text-[9.5px] leading-none whitespace-nowrap"
                                                            title={t('planning.gps_departed_done', 'Équipe passée et déjà partie (GPS)')}
                                                        >
                                                            ✓ {t('live.departed_short', 'Parti')}
                                                        </span>
                                                    ) : (() => {
                                                        const remKm = syncedJob.estimated_road_km ?? (syncedJob.truck_to_site_km != null ? Math.round(syncedJob.truck_to_site_km * 1.2 * 10) / 10 : null);
                                                        if (remKm != null && remKm > 1.0) {
                                                            return (
                                                                <span
                                                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30 font-extrabold text-[9.5px] leading-none tabular-nums whitespace-nowrap"
                                                                    title={t('live.distance_remaining_to_site', 'Distance estimée restante jusqu\'au chantier')}
                                                                >
                                                                    ~{Math.round(remKm)} km
                                                                </span>
                                                            );
                                                        }
                                                        return null;
                                                    })()}
                                                    {syncedJob.surface_m2 && (
                                                        <span className="font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">{syncedJob.surface_m2}m²</span>
                                                    )}
                                                    {syncedJob.total_today > 1 && (
                                                        <span className="px-1 rounded bg-blue-600/15 dark:bg-sky-400/20 text-blue-700 dark:text-sky-300 font-black text-[8.5px] tabular-nums">
                                                            +{syncedJob.total_today - 1}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                        {isFocused && (
                                            <div className="flex items-center gap-1.5 ml-4 mt-0.5">
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        const next3D = !isSatellite3D;
                                                        setIsSatellite3D(next3D);
                                                        if (next3D && mapRef.current) {
                                                            mapRef.current.flyTo([v.lat, v.lng], 18, { animate: true, duration: 0.9 });
                                                        }
                                                    }}
                                                    className={`flex-1 h-6 px-2 rounded-md text-[10px] font-extrabold flex items-center justify-center gap-1 border transition-all cursor-pointer ${
                                                        isSatellite3D
                                                            ? 'bg-blue-600 text-white border-blue-600 shadow-2xs'
                                                            : 'bg-white dark:bg-slate-800 hover:bg-blue-50 text-slate-700 dark:text-slate-200 hover:text-blue-700 border-slate-200 dark:border-slate-700'
                                                    }`}
                                                    title="3D / Satellite View"
                                                >
                                                    <Box className="w-3 h-3 shrink-0" />
                                                    <span>3D</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        focusedVehicleIdRef.current = v.id;
                                                        setFocusedVehicleId(v.id);
                                                        setStreetViewVehicle(v);
                                                    }}
                                                    className="flex-1 h-6 px-2 rounded-md text-[10px] font-extrabold flex items-center justify-center gap-1 bg-white dark:bg-slate-800 hover:bg-blue-50 text-slate-700 dark:text-slate-200 hover:text-blue-700 border border-slate-200 dark:border-slate-700 transition-all cursor-pointer whitespace-nowrap"
                                                    title="Street View 360°"
                                                >
                                                    <Eye className="w-3 h-3 shrink-0" />
                                                    <span>Street View</span>
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                )
                            })}
                        </div>
                    </div>
                )}
                <MapContainer ref={mapRef}
                    center={center}
                    zoom={8}
                    className="w-full h-full"
                    style={{ background: '#f8fafc' }}
                    zoomControl={true}
                    scrollWheelZoom={isMapFull}
                >
                    <TileLayer
                        key={isSatellite3D ? 'sat-3d' : 'road-2d'}
                        url={
                            isSatellite3D
                                ? "https://mt1.google.com/vt/lyrs=y&hl=fr&x={x}&y={y}&z={z}"
                                : "https://mt1.google.com/vt/lyrs=m&hl=fr&x={x}&y={y}&z={z}"
                        }
                        attribution="&copy; Google Maps"
                        maxZoom={20}
                    />
                    <LiveMapWeatherOverlay showCard={showWeatherCard} onToggleCard={setShowWeatherCard} showRadarFx={showRadarFx} workOrders={workOrders} isMapFull={isMapFull} />
                    <ZoomTracker onZoomChange={setMapZoom} onMapBackgroundClick={handleMapBackgroundClick} />
                    {soloVehicleObj && (
                        <SoloVehicleAutoFocus
                            soloVehicle={soloVehicleObj}
                            markerRefs={markerRefs}
                            lastToggleTsRef={lastToggleTsRef}
                        />
                    )}
                    {!soloVehicleId && vehicles.length > 0 && <FitBounds vehicles={vehicles} isMapFull={isMapFull} focusedVehicleId={focusedVehicleId} />}

                    {/* Sand Stations Markers */}
                    {isDavideChape && showSandStations && (() => {
                        const validPrices = sandStations
                            .map(s => parseFloat(s.price_per_ton))
                            .filter(p => !isNaN(p))
                            .sort((a, b) => a - b);

                        const getPriceColor = (priceStr) => {
                            if (priceStr == null || priceStr === '') return '#64748b'; // slate-500
                            const price = parseFloat(priceStr);
                            if (isNaN(price) || validPrices.length === 0) return '#64748b';
                            if (validPrices[0] === validPrices[validPrices.length - 1]) return '#10b981'; // green

                            const lessCount = validPrices.filter(p => p < price).length;
                            const ratio = lessCount / Math.max(1, validPrices.length - 1);
                            if (ratio < 0.34) return '#10b981'; // emerald-500
                            if (ratio < 0.67) return '#f59e0b'; // amber-500
                            return '#ef4444'; // red-500
                        };

                        return sandStations.filter(s => s.latitude && s.longitude).map((s) => (
                            <Marker
                                key={`sand-${s.id}`}
                                position={[s.latitude, s.longitude]}
                                icon={L.divIcon({
                                    html: `<div style="background-color: ${getPriceColor(s.price_per_ton)}; width: 24px; height: 24px; border-radius: 50%; border: 2px solid white; box-shadow: 0 2px 5px rgba(0,0,0,0.3); display: flex; align-items: center; justify-content: center; color: white; font-weight: bold; font-size: 11px;">S</div>`,
                                    className: '',
                                    iconSize: [24, 24],
                                    iconAnchor: [12, 12],
                                    popupAnchor: [0, -12]
                                })}
                            >
                                <Popup className="tracking-popup">
                                    <div className="font-bold text-sm text-slate-900">{s.name}</div>
                                    <div className="text-xs text-slate-500 mt-1">{s.address}</div>
                                    {s.price_per_ton != null && s.price_per_ton !== '' && (
                                        <div className="text-xs font-bold text-slate-700 mt-2 bg-slate-50 p-2 border border-slate-100 rounded-lg flex items-center justify-between">
                                            <span>Preț:</span>
                                            <span className="text-emerald-600 text-sm">{s.price_per_ton} € / tonă</span>
                                        </div>
                                    )}
                                </Popup>
                            </Marker>
                        ));
                    })()}

                    {(() => {
                        const vehicleOffsets = computeVehiclePixelOffsets(displayedVehicles, mapZoom, isMapFull);
                        return displayedVehicles.map(v => {
                            const syncedJob = getSyncedPlanningJob(v);
                            const jobCity = syncedJob ? extractShortCity(syncedJob.site_address) : '';
                            return (
                                <Marker
                                    key={v.id}
                                    ref={(el) => {
                                        if (el) markerRefs.current[v.id] = el;
                                    }}
                                    position={[v.lat, v.lng]}
                                    icon={createVehicleIcon(v.team_color, v.name, v.avatar_url, v.vehicle_type, v.speed, vehicleOffsets[v.id] || [0, 0], isMapFull)}
                                    eventHandlers={{
                                        click: (e) => {
                                            handleVehicleToggleZoom(v, e.target);
                                        },
                                        popupopen: () => {
                                            fetchSpeedLimitForVehicle(v);
                                        }
                                    }}
                                >
                                    <Popup className="tracking-popup">
                                        <div className="flex items-center gap-2.5 mb-1.5">
                                            {v.avatar_url && (
                                                <img
                                                    src={v.avatar_url.startsWith('http') ? v.avatar_url : `http://davidechape.localhost:5678${v.avatar_url}`}
                                                    alt="avatar"
                                                    className="w-8 h-8 rounded-full object-cover border-2 shrink-0"
                                                    style={{ borderColor: v.team_color }}
                                                />
                                            )}
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                    <span className="text-sm font-extrabold text-slate-900">{v.name}</span>
                                                    {v.plate_number && v.plate_number !== 'NN' && (
                                                        <EuroPlate number={v.plate_number} country="B" size="xs" />
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="text-xs mt-1 text-slate-500">{t('live.last_seen', 'Vu')}: {formatLastSeen(v.last_seen, t)}</div>
                                        {v.location_text && (
                                            <div className="text-xs mt-1 text-blue-600 font-bold">{v.location_text}</div>
                                        )}
                                        {v.speed != null && (() => {
                                            const speedVal = Math.round(Number(v.speed));
                                            const isMoving = speedVal >= 5;
                                            const slInfo = isMoving ? speedLimitsById[v.id] : null;
                                            const truckLimit = slInfo?.speed_limit_kmh ?? null;
                                            const isOverLimit = truckLimit != null && speedVal > truckLimit + 3;
                                            const roadLabel = slInfo?.road_ref || slInfo?.road_name || '';
                                            const limitTitle = truckLimit != null
                                                ? `${t('live.truck_speed_limit', 'Limite légale camion (>7.5T)')}: ${truckLimit} km/h${roadLabel ? ` (${roadLabel})` : ''}`
                                                : '';
                                            return (
                                                <div className="mt-1.5 flex items-center justify-between gap-2">
                                                    <div className={`text-xs tabular-nums whitespace-nowrap ${isOverLimit ? 'text-rose-600 font-extrabold' : 'text-slate-600 font-semibold'}`}>
                                                        {t('live.speed', 'Vitesse')}: <span className={isOverLimit ? 'text-rose-600' : 'text-slate-900 font-bold'}>{speedVal} km/h</span>
                                                    </div>
                                                    {isMoving && truckLimit != null && (
                                                        <div className="flex items-center gap-1.5 shrink-0">
                                                            {roadLabel && (
                                                                <span className="text-[10px] font-bold text-slate-500 max-w-[95px] truncate" title={roadLabel}>
                                                                    {roadLabel}
                                                                </span>
                                                            )}
                                                            <SpeedLimitSign
                                                                limit={truckLimit}
                                                                speed={speedVal}
                                                                size="sm"
                                                                title={limitTitle}
                                                            />
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })()}
                                        {syncedJob && (
                                            <div className="mt-2 pt-2 border-t border-slate-100 text-xs">
                                                <div className="font-bold text-blue-700 flex items-center justify-between gap-2">
                                                    <span className="flex items-center gap-1 min-w-0 truncate">
                                                        <ClipboardList className="w-3.5 h-3.5 shrink-0 text-blue-600" />
                                                        <span className="truncate">{syncedJob.start_time} · {syncedJob.client_name}</span>
                                                    </span>
                                                    {syncedJob.surface_m2 && (
                                                        <span className="text-emerald-600 font-extrabold tabular-nums shrink-0">{syncedJob.surface_m2}m²</span>
                                                    )}
                                                </div>
                                                {jobCity && (
                                                    <div className="text-[11px] text-slate-500 mt-0.5 truncate">{syncedJob.site_address}</div>
                                                )}
                                                {!syncedJob.is_at_site && syncedJob.presence_state !== 'departed' && (() => {
                                                    const remKm = syncedJob.estimated_road_km ?? (syncedJob.truck_to_site_km != null ? Math.round(syncedJob.truck_to_site_km * 1.2 * 10) / 10 : null);
                                                    if (remKm != null && remKm > 1.0) {
                                                        return (
                                                            <div className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200 text-[10.5px] font-extrabold tabular-nums whitespace-nowrap">
                                                                <Navigation className="w-3 h-3 shrink-0 text-sky-600" />
                                                                <span>{t('live.remaining_to_site', 'Restant jusqu\'au chantier')}: ~{remKm} km</span>
                                                            </div>
                                                        );
                                                    }
                                                    return null;
                                                })()}
                                            </div>
                                        )}
                                        {/* Stylized Vector Action Buttons: 3D Satellite & Street View (Zero Emojis) */}
                                        <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    const next3D = !isSatellite3D;
                                                    setIsSatellite3D(next3D);
                                                    if (next3D && mapRef.current) {
                                                        mapRef.current.flyTo([v.lat, v.lng], 18, { animate: true, duration: 0.9 });
                                                    }
                                                }}
                                                className={`flex-1 h-7 px-2.5 rounded-lg text-[11px] font-extrabold flex items-center justify-center gap-1.5 border transition-all cursor-pointer ${
                                                    isSatellite3D
                                                        ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                                                        : 'bg-slate-50 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border-slate-200/90 hover:border-blue-300'
                                                }`}
                                                title="3D / Satellite View"
                                            >
                                                <Box className="w-3.5 h-3.5 shrink-0" />
                                                <span>3D</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    focusedVehicleIdRef.current = v.id;
                                                    setFocusedVehicleId(v.id);
                                                    setStreetViewVehicle(v);
                                                }}
                                                className="flex-1 h-7 px-2.5 rounded-lg text-[11px] font-extrabold flex items-center justify-center gap-1.5 bg-slate-50 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200/90 hover:border-blue-300 transition-all cursor-pointer whitespace-nowrap"
                                                title="Street View 360°"
                                            >
                                                <Eye className="w-3.5 h-3.5 shrink-0" />
                                                <span>Street View</span>
                                            </button>
                                        </div>
                                    </Popup>
                                </Marker>
                            );
                        });
                    })()}
                </MapContainer>

                {/* In-App Street View 360° Overlay Panel — Smart Nearest Panorama (<=350m) + Automatic Satellite Fallback */}
                {streetViewVehicle && (() => {
                    const svHeading = Math.round(Number(streetViewVehicle.heading) || 0) % 360;
                    const svCardinal = formatCardinalDirection(svHeading);
                    const svCity = getNearestLocalityName(streetViewVehicle.lat, streetViewVehicle.lng);
                    const hasResolvedPano = svState.status === 'exact' || svState.status === 'snapped';
                    const activeMode = svState.forcedMode || (svState.status === 'satellite' ? 'satellite' : 'streetview');
                    const panoLat = hasResolvedPano && svState.lat != null ? svState.lat : streetViewVehicle.lat;
                    const panoLng = hasResolvedPano && svState.lng != null ? svState.lng : streetViewVehicle.lng;
                    const panoHeading = hasResolvedPano ? svState.heading : svHeading;
                    // Re-anchor iframe only when resolved panorama or mode changes
                    const svKey = `sv-${activeMode}-${streetViewVehicle.id}-${Number(panoLat).toFixed(4)}-${Number(panoLng).toFixed(4)}-${Math.round(panoHeading / 10) * 10}`;
                    const iframeSrc = activeMode === 'satellite'
                        ? `https://maps.google.com/maps?q=${streetViewVehicle.lat},${streetViewVehicle.lng}&t=k&z=19&output=embed`
                        : `https://maps.google.com/maps?q=&layer=c&cbll=${panoLat},${panoLng}&cbp=11,${panoHeading},0,0,0&output=svembed`;
                    const externalMapsUrl = activeMode === 'satellite'
                        ? `https://www.google.com/maps/search/?api=1&query=${streetViewVehicle.lat},${streetViewVehicle.lng}`
                        : `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${panoLat},${panoLng}&heading=${panoHeading}&pitch=0`;
                    return (
                        <div
                            className="absolute inset-3 z-[1200] bg-slate-900/95 backdrop-blur-md rounded-2xl shadow-2xl border border-slate-700/80 flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="px-4 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-7 h-7 rounded-lg bg-blue-600/20 border border-blue-500/40 flex items-center justify-center text-sky-400 shrink-0">
                                        <Eye className="w-4 h-4" />
                                    </div>
                                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                                        <span className="text-xs font-extrabold text-white truncate">{streetViewVehicle.name}</span>
                                        {streetViewVehicle.plate_number && streetViewVehicle.plate_number !== 'NN' && (
                                            <EuroPlate number={streetViewVehicle.plate_number} country="B" size="xs" />
                                        )}
                                        {streetViewVehicle.speed != null && (() => {
                                            const svSpeed = Math.round(Number(streetViewVehicle.speed));
                                            const svIsMoving = svSpeed >= 5;
                                            const svSlInfo = svIsMoving ? speedLimitsById[streetViewVehicle.id] : null;
                                            const svTruckLimit = svSlInfo?.speed_limit_kmh ?? null;
                                            const svOverLimit = svTruckLimit != null && svSpeed > svTruckLimit + 3;
                                            const svRoadLabel = svSlInfo?.road_ref || svSlInfo?.road_name || '';
                                            const svLimitTitle = svTruckLimit != null
                                                ? `${t('live.truck_speed_limit', 'Limite légale camion (>7.5T)')}: ${svTruckLimit} km/h${svRoadLabel ? ` (${svRoadLabel})` : ''}`
                                                : '';
                                            return (
                                                <span className="inline-flex items-center gap-1.5 shrink-0">
                                                    <span className={`text-[11px] font-bold tabular-nums whitespace-nowrap ${svOverLimit ? 'text-rose-400 font-extrabold' : 'text-sky-400'}`}>
                                                        · {svSpeed} km/h
                                                    </span>
                                                    {svIsMoving && svTruckLimit != null && (
                                                        <SpeedLimitSign
                                                            limit={svTruckLimit}
                                                            speed={svSpeed}
                                                            size="xs"
                                                            title={svLimitTitle}
                                                        />
                                                    )}
                                                </span>
                                            );
                                        })()}
                                        <span
                                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[10.5px] font-extrabold text-emerald-400 tabular-nums"
                                            title={t('live.gps_heading', 'Direction GPS')}
                                        >
                                            <Navigation
                                                className="w-3 h-3 text-emerald-400 shrink-0 transition-transform duration-300"
                                                style={{ transform: `rotate(${svHeading}deg)` }}
                                            />
                                            <span>{svCardinal} · {svHeading}°</span>
                                        </span>
                                        {svCity && (
                                            <span className="text-[11px] font-semibold text-slate-300 truncate">
                                                · {svCity}
                                            </span>
                                        )}
                                        {activeMode === 'streetview' && svState.status === 'snapped' && svState.distMeters > 0 && (
                                            <span
                                                className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/30 text-[10.5px] font-bold text-amber-300 tabular-nums whitespace-nowrap"
                                                title={t('live.streetview_snapped_hint', 'Caméra Street View la plus proche sur la voie publique, orientée vers le camion')}
                                            >
                                                {t('live.streetview_nearest_road', 'Rue proche')} · ~{svState.distMeters} m
                                            </span>
                                        )}
                                        {activeMode === 'satellite' && svState.status === 'satellite' && (
                                            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-400/30 text-[10.5px] font-bold text-sky-300 whitespace-nowrap">
                                                {t('live.satellite_fallback', 'Vue Satellite (hors voirie)')}
                                            </span>
                                        )}
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => setSvState(prev => ({
                                            ...prev,
                                            forcedMode: activeMode === 'satellite' ? 'streetview' : 'satellite',
                                        }))}
                                        className="h-7 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                                        title={activeMode === 'satellite' ? 'Street View' : t('live.satellite_view', 'Satellite')}
                                    >
                                        <Layers className="w-3.5 h-3.5 shrink-0" />
                                        <span>{activeMode === 'satellite' ? 'Street View' : t('live.satellite_view', 'Satellite')}</span>
                                    </button>
                                    <a
                                        href={externalMapsUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="h-7 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap"
                                        title="Google Maps"
                                    >
                                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                                        <span>Google Maps</span>
                                    </a>
                                    <button
                                        type="button"
                                        onClick={() => setStreetViewVehicle(null)}
                                        className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white border border-slate-700 flex items-center justify-center transition-colors cursor-pointer"
                                        title={t('common.close', 'Fermer')}
                                    >
                                        <X className="w-4 h-4" />
                                    </button>
                                </div>
                            </div>
                            <div className="flex-1 relative bg-slate-950">
                                {svState.status === 'loading' ? (
                                    <div className="absolute inset-0 flex items-center justify-center text-slate-400 text-xs font-semibold">
                                        {t('common.loading', 'Chargement...')}
                                    </div>
                                ) : (
                                    <iframe
                                        key={svKey}
                                        title={`Street View - ${streetViewVehicle.name}`}
                                        src={iframeSrc}
                                        className="w-full h-full border-0"
                                        allowFullScreen
                                    />
                                )}
                            </div>
                        </div>
                    );
                })()}
            </div>
        </div>
    )
}
