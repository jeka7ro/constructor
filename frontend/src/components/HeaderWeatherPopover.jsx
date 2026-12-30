import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
    Sun, CloudSun, Cloud, CloudFog, CloudDrizzle, CloudRain,
    CloudSnow, CloudLightning, Wind, Droplets, Thermometer,
    Sunrise, Sunset, RefreshCw, X, AlertTriangle, Snowflake,
    Flame, CloudRainWind, ChevronDown, MapPin
} from 'lucide-react';

const CACHE_PREFIX = 'pontaj_apple_weather_v1_';
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const ERROR_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes backoff on network/429 failure
const DISMISSED_ALERT_KEY = 'pontaj_severe_weather_dismissed_v1';
const inFlightRequests = new Map();
const errorCooldownMap = new Map();

// ── WMO Weather Code Helpers ──────────────────────────────────────────────────
export function getWeatherVisual(code = 0) {
    const c = Number(code) || 0;
    if (c >= 95) return { Icon: CloudLightning, color: 'text-amber-500 dark:text-amber-400', key: 'thunderstorm', fallback: 'Orage' };
    if ([56, 57, 66, 67].includes(c)) return { Icon: CloudSnow, color: 'text-cyan-600 dark:text-cyan-300', key: 'freezing_rain', fallback: 'Pluie verglaçante' };
    if (c >= 71 && c <= 86) return { Icon: CloudSnow, color: 'text-sky-500 dark:text-sky-300', key: 'snow', fallback: 'Neige' };
    if ([65, 82].includes(c)) return { Icon: CloudRainWind, color: 'text-blue-600 dark:text-blue-400', key: 'heavy_rain', fallback: 'Pluie forte' };
    if ((c >= 61 && c <= 64) || (c >= 80 && c <= 81)) return { Icon: CloudRain, color: 'text-sky-600 dark:text-sky-400', key: 'rain', fallback: 'Pluie' };
    if (c >= 51 && c <= 55) return { Icon: CloudDrizzle, color: 'text-sky-500 dark:text-sky-300', key: 'drizzle', fallback: 'Bruine' };
    if (c >= 45 && c <= 48) return { Icon: CloudFog, color: 'text-neutral-500 dark:text-neutral-400', key: 'fog', fallback: 'Brouillard' };
    if (c === 3) return { Icon: Cloud, color: 'text-neutral-500 dark:text-neutral-300', key: 'overcast', fallback: 'Couvert' };
    if (c === 1 || c === 2) return { Icon: CloudSun, color: 'text-amber-500 dark:text-amber-300', key: 'partly_cloudy', fallback: 'Partiellement nuageux' };
    return { Icon: Sun, color: 'text-amber-500 dark:text-amber-400', key: 'clear', fallback: 'Ensoleillé' };
}

function mapMetSymbolToWmo(sym = '') {
    const s = String(sym).toLowerCase();
    if (s.includes('thunder')) return 95;
    if (s.includes('heavysnow')) return 75;
    if (s.includes('snow') || s.includes('sleet')) return 73;
    if (s.includes('heavyrain')) return 65;
    if (s.includes('rain') || s.includes('drizzle')) return 61;
    if (s.includes('fog')) return 45;
    if (s.includes('partlycloudy') || s.includes('fair')) return 2;
    if (s.includes('cloudy')) return 3;
    return 0;
}

// ── Fetch Detailed 24h + 7-Day Forecast (Open-Meteo + MET Norway Fallback) ───
export async function fetchDetailedForecast(lat, lon, forceRefresh = false) {
    const rLat = Number(lat || 50.8503).toFixed(2);
    const rLon = Number(lon || 4.3517).toFixed(2);
    const cacheKey = `${CACHE_PREFIX}${rLat}_${rLon}`;

    if (!forceRefresh) {
        try {
            const raw = localStorage.getItem(cacheKey);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed?.ts && (Date.now() - parsed.ts) < CACHE_TTL_MS && Array.isArray(parsed.daily) && parsed.daily.length >= 3) {
                    return parsed;
                }
            }
        } catch (_) {}

        // Backoff if both providers failed recently (prevents any retry loop on 429/offline)
        const lastErrTs = errorCooldownMap.get(cacheKey) || 0;
        if (lastErrTs && (Date.now() - lastErrTs) < ERROR_COOLDOWN_MS) {
            return null;
        }
    }

    // Deduplicate concurrent calls (e.g. StrictMode double-mount or rapid state updates)
    if (inFlightRequests.has(cacheKey)) {
        return inFlightRequests.get(cacheKey);
    }

    const requestPromise = (async () => {
    // 1. Primary: Open-Meteo (1 single compact request: current + hourly 36h + daily 7 days)
    try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${rLat}&longitude=${rLon}`
            + `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_gusts_10m,precipitation`
            + `&hourly=temperature_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_gusts_10m`
            + `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,sunrise,sunset`
            + `&forecast_days=7&timezone=auto`;
        const res = await fetch(url);
        if (res.ok) {
            const data = await res.json();
            if (data?.current && data?.daily?.time?.length) {
                const nowIsoHour = (data.current.time || '').slice(0, 13); // YYYY-MM-DDTHH
                const hTimes = data.hourly?.time || [];
                let startIdx = hTimes.findIndex((t) => String(t).slice(0, 13) >= nowIsoHour);
                if (startIdx < 0) startIdx = 0;

                const hourly = [];
                for (let i = startIdx; i < Math.min(startIdx + 24, hTimes.length); i++) {
                    hourly.push({
                        time: hTimes[i],
                        temp: Math.round(Number(data.hourly.temperature_2m?.[i] ?? 0)),
                        rainProb: Math.round(Number(data.hourly.precipitation_probability?.[i] ?? 0)),
                        rainMm: Number((data.hourly.precipitation?.[i] ?? 0).toFixed(1)),
                        code: Number(data.hourly.weather_code?.[i] ?? 0),
                        wind: Math.round(Number(data.hourly.wind_speed_10m?.[i] ?? 0)),
                        gusts: Math.round(Number(data.hourly.wind_gusts_10m?.[i] ?? 0)),
                    });
                }

                const daily = data.daily.time.map((dateStr, idx) => ({
                    date: dateStr,
                    code: Number(data.daily.weather_code?.[idx] ?? 0),
                    max: Math.round(Number(data.daily.temperature_2m_max?.[idx] ?? 0)),
                    min: Math.round(Number(data.daily.temperature_2m_min?.[idx] ?? 0)),
                    rainMm: Number((data.daily.precipitation_sum?.[idx] ?? 0).toFixed(1)),
                    rainProb: Math.round(Number(data.daily.precipitation_probability_max?.[idx] ?? 0)),
                    windMax: Math.round(Number(data.daily.wind_speed_10m_max?.[idx] ?? 0)),
                    gustsMax: Math.round(Number(data.daily.wind_gusts_10m_max?.[idx] ?? 0)),
                    sunrise: (data.daily.sunrise?.[idx] || '').slice(11, 16) || null,
                    sunset: (data.daily.sunset?.[idx] || '').slice(11, 16) || null,
                }));

                const payload = {
                    source: 'open-meteo',
                    ts: Date.now(),
                    timezone: data.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
                    current: {
                        temp: Math.round(Number(data.current.temperature_2m)),
                        feelsLike: Math.round(Number(data.current.apparent_temperature ?? data.current.temperature_2m)),
                        humidity: Math.round(Number(data.current.relative_humidity_2m ?? 0)),
                        code: Number(data.current.weather_code ?? 0),
                        wind: Math.round(Number(data.current.wind_speed_10m ?? 0)),
                        gusts: Math.round(Number(data.current.wind_gusts_10m ?? data.current.wind_speed_10m ?? 0)),
                        rainMm: Number((data.current.precipitation ?? 0).toFixed(1)),
                    },
                    hourly,
                    daily,
                };
                try { localStorage.setItem(cacheKey, JSON.stringify(payload)); } catch (_) {}
                return payload;
            }
        }
    } catch (_) {}

    // 2. Fallback: MET Norway (ECMWF) if Open-Meteo is rate-limited
    try {
        const metRes = await fetch(`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${rLat}&lon=${rLon}`);
        if (metRes.ok) {
            const met = await metRes.json();
            const series = met?.properties?.timeseries || [];
            if (series.length > 0) {
                const first = series[0];
                const d0 = first.data?.instant?.details || {};
                const sym0 = first.data?.next_1_hours?.summary?.symbol_code || first.data?.next_6_hours?.summary?.symbol_code || '';

                const hourly = series.slice(0, 24).map((s) => {
                    const det = s.data?.instant?.details || {};
                    const n1 = s.data?.next_1_hours || s.data?.next_6_hours || {};
                    const rain = Number(n1?.details?.precipitation_amount ?? 0);
                    return {
                        time: s.time,
                        temp: Math.round(Number(det.air_temperature ?? 0)),
                        rainProb: rain > 0.2 ? 75 : (rain > 0 ? 40 : 0),
                        rainMm: Number(rain.toFixed(1)),
                        code: mapMetSymbolToWmo(n1?.summary?.symbol_code || ''),
                        wind: Math.round(Number(det.wind_speed ?? 0) * 3.6),
                        gusts: Math.round(Number(det.wind_speed_of_gust ?? det.wind_speed ?? 0) * 3.6),
                    };
                });

                const byDay = {};
                series.forEach((s) => {
                    const dayKey = String(s.time || '').slice(0, 10);
                    if (!dayKey) return;
                    const det = s.data?.instant?.details || {};
                    const n6 = s.data?.next_6_hours || s.data?.next_1_hours || {};
                    const temp = Number(det.air_temperature ?? 0);
                    const wind = Number(det.wind_speed ?? 0) * 3.6;
                    const gusts = Number(det.wind_speed_of_gust ?? det.wind_speed ?? 0) * 3.6;
                    const rain = Number(n6?.details?.precipitation_amount ?? 0);
                    const code = mapMetSymbolToWmo(n6?.summary?.symbol_code || '');
                    if (!byDay[dayKey]) {
                        byDay[dayKey] = { date: dayKey, max: temp, min: temp, rainMm: 0, windMax: wind, gustsMax: gusts, codes: [code] };
                    } else {
                        byDay[dayKey].max = Math.max(byDay[dayKey].max, temp);
                        byDay[dayKey].min = Math.min(byDay[dayKey].min, temp);
                        byDay[dayKey].windMax = Math.max(byDay[dayKey].windMax, wind);
                        byDay[dayKey].gustsMax = Math.max(byDay[dayKey].gustsMax, gusts);
                        byDay[dayKey].rainMm += rain;
                        byDay[dayKey].codes.push(code);
                    }
                });

                const daily = Object.values(byDay).slice(0, 7).map((d) => ({
                    date: d.date,
                    code: Math.max(...d.codes),
                    max: Math.round(d.max),
                    min: Math.round(d.min),
                    rainMm: Number(d.rainMm.toFixed(1)),
                    rainProb: d.rainMm >= 2 ? 80 : (d.rainMm > 0.2 ? 45 : 0),
                    windMax: Math.round(d.windMax),
                    gustsMax: Math.round(d.gustsMax),
                    sunrise: null,
                    sunset: null,
                }));

                const payload = {
                    source: 'met-no',
                    ts: Date.now(),
                    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                    current: {
                        temp: Math.round(Number(d0.air_temperature ?? 0)),
                        feelsLike: Math.round(Number(d0.air_temperature ?? 0)),
                        humidity: Math.round(Number(d0.relative_humidity ?? 0)),
                        code: mapMetSymbolToWmo(sym0),
                        wind: Math.round(Number(d0.wind_speed ?? 0) * 3.6),
                        gusts: Math.round(Number(d0.wind_speed_of_gust ?? d0.wind_speed ?? 0) * 3.6),
                        rainMm: Number((first.data?.next_1_hours?.details?.precipitation_amount ?? 0).toFixed(1)),
                    },
                    hourly,
                    daily,
                };
                try { localStorage.setItem(cacheKey, JSON.stringify(payload)); } catch (_) {}
                return payload;
            }
        }
    } catch (_) {}

    errorCooldownMap.set(cacheKey, Date.now());
    return null;
    })().finally(() => {
        inFlightRequests.delete(cacheKey);
    });

    inFlightRequests.set(cacheKey, requestPromise);
    return requestPromise;
}

// ── Severe Weather Alert Engine (ONLY Major Outdoor Construction Hazards) ────
export function detectSevereWeatherAlerts(forecast) {
    if (!forecast?.daily?.length) return [];
    const alerts = [];
    const cur = forecast.current || {};
    const next48Days = forecast.daily.slice(0, 2); // Today + Tomorrow
    const next24Hours = (forecast.hourly || []).slice(0, 24);

    // 1. Severe Frost / Gel (<= 0°C now OR <= -1°C in next 48h — critical for chape & hoses)
    const min48 = Math.min(
        cur.temp ?? 99,
        ...next48Days.map((d) => d.min),
        ...next24Hours.map((h) => h.temp)
    );
    if ((cur.temp != null && cur.temp <= 0) || min48 <= -1) {
        const dayIdx = (cur.temp != null && cur.temp <= 0) ? 0 : (next48Days[0]?.min <= -1 ? 0 : 1);
        alerts.push({
            id: 'frost',
            severity: min48 <= -3 ? 'danger' : 'warn',
            dayIdx,
            metric: `${min48}°C`,
            Icon: Snowflake,
        });
    }

    // 2. Thunderstorm / Hail (WMO 95, 96, 99)
    const stormDayIdx = next48Days.findIndex((d) => d.code >= 95);
    const stormNow = (cur.code || 0) >= 95 || next24Hours.some((h) => h.code >= 95);
    if (stormNow || stormDayIdx >= 0) {
        alerts.push({
            id: 'storm',
            severity: 'danger',
            dayIdx: stormNow ? 0 : stormDayIdx,
            metric: '⚡',
            Icon: CloudLightning,
        });
    }

    // 3. Freezing Rain / Heavy Snow / Ice (WMO 56, 57, 66, 67, 75, 86)
    const iceCodes = new Set([56, 57, 66, 67, 75, 86]);
    const iceDayIdx = next48Days.findIndex((d) => iceCodes.has(d.code));
    const iceNow = iceCodes.has(cur.code) || next24Hours.some((h) => iceCodes.has(h.code));
    if (iceNow || iceDayIdx >= 0) {
        alerts.push({
            id: 'snow_ice',
            severity: 'danger',
            dayIdx: iceNow ? 0 : iceDayIdx,
            metric: '❄️',
            Icon: CloudSnow,
        });
    }

    // 4. Dangerous Wind / Gale Gusts (>= 65 km/h gusts or >= 50 km/h sustained)
    const maxGusts48 = Math.max(cur.gusts ?? 0, ...next48Days.map((d) => d.gustsMax || 0));
    const maxWind48 = Math.max(cur.wind ?? 0, ...next48Days.map((d) => d.windMax || 0));
    if (maxGusts48 >= 65 || maxWind48 >= 50) {
        const dayIdx = (cur.gusts >= 65 || next48Days[0]?.gustsMax >= 65 || next48Days[0]?.windMax >= 50) ? 0 : 1;
        alerts.push({
            id: 'wind',
            severity: maxGusts48 >= 80 ? 'danger' : 'warn',
            dayIdx,
            metric: `${Math.max(maxGusts48, maxWind48)} km/h`,
            Icon: Wind,
        });
    }

    // 5. Torrential / Heavy Rain (>= 20 mm/day or WMO 65, 82)
    const heavyRainIdx = next48Days.findIndex((d) => (d.rainMm || 0) >= 20 || [65, 82].includes(d.code));
    if (heavyRainIdx >= 0) {
        const mm = next48Days[heavyRainIdx].rainMm;
        alerts.push({
            id: 'heavy_rain',
            severity: mm >= 35 ? 'danger' : 'warn',
            dayIdx: heavyRainIdx,
            metric: mm > 0 ? `${mm} mm` : '🌧️',
            Icon: CloudRainWind,
        });
    }

    // 6. Extreme Heat (>= 33°C — fast chape drying & worker heat stress)
    const maxTemp48 = Math.max(cur.temp ?? -99, ...next48Days.map((d) => d.max));
    if (maxTemp48 >= 33) {
        const dayIdx = (next48Days[0]?.max >= 33 || cur.temp >= 33) ? 0 : 1;
        alerts.push({
            id: 'heat',
            severity: maxTemp48 >= 36 ? 'danger' : 'warn',
            dayIdx,
            metric: `${maxTemp48}°C`,
            Icon: Flame,
        });
    }

    // Sort danger first
    alerts.sort((a, b) => (a.severity === 'danger' ? 0 : 1) - (b.severity === 'danger' ? 0 : 1));
    return alerts;
}

function getAlertCopy(alert, t) {
    const when = alert.dayIdx === 0
        ? t('weather_apple.today', 'Aujourd\'hui')
        : t('weather_apple.tomorrow', 'Demain');

    switch (alert.id) {
        case 'frost':
            return {
                title: t('weather_apple.alert_frost_title', 'Alerte gel sévère'),
                desc: t('weather_apple.alert_frost_desc', '{{when}} ({{metric}}) — Risque de gel pour la chape et les tuyaux.', { when, metric: alert.metric }),
            };
        case 'storm':
            return {
                title: t('weather_apple.alert_storm_title', 'Alerte orage violent'),
                desc: t('weather_apple.alert_storm_desc', '{{when}} — Orages / grêle attendus. Sécurisez le matériel extérieur.', { when }),
            };
        case 'snow_ice':
            return {
                title: t('weather_apple.alert_ice_title', 'Alerte neige / verglas'),
                desc: t('weather_apple.alert_ice_desc', '{{when}} — Risque routier camions et arrêt des travaux extérieurs.', { when }),
            };
        case 'wind':
            return {
                title: t('weather_apple.alert_wind_title', 'Alerte rafales violentes'),
                desc: t('weather_apple.alert_wind_desc', '{{when}} (jusqu\'à {{metric}}) — Prudence camions et chantiers exposés.', { when, metric: alert.metric }),
            };
        case 'heavy_rain':
            return {
                title: t('weather_apple.alert_rain_title', 'Alerte fortes pluies'),
                desc: t('weather_apple.alert_rain_desc', '{{when}} ({{metric}}) — Fortes précipitations prévues sur les chantiers.', { when, metric: alert.metric }),
            };
        case 'heat':
            return {
                title: t('weather_apple.alert_heat_title', 'Alerte canicule'),
                desc: t('weather_apple.alert_heat_desc', '{{when}} ({{metric}}) — Risque de séchage trop rapide de la chape et coup de chaleur.', { when, metric: alert.metric }),
            };
        default:
            return { title: t('weather_apple.alert_generic', 'Alerte météo sévère'), desc: '' };
    }
}

export function buildTestSevereWeatherAlerts(kind = 'frost') {
    const k = String(kind || 'frost').toLowerCase();
    const map = {
        frost: { id: 'frost', severity: 'danger', dayIdx: 1, metric: '-4°C', Icon: Snowflake },
        storm: { id: 'storm', severity: 'danger', dayIdx: 0, metric: '⚡', Icon: CloudLightning },
        snow_ice: { id: 'snow_ice', severity: 'danger', dayIdx: 0, metric: '❄️', Icon: CloudSnow },
        wind: { id: 'wind', severity: 'warn', dayIdx: 0, metric: '74 km/h', Icon: Wind },
        heavy_rain: { id: 'heavy_rain', severity: 'warn', dayIdx: 0, metric: '28 mm', Icon: CloudRainWind },
        heat: { id: 'heat', severity: 'warn', dayIdx: 0, metric: '35°C', Icon: Flame },
    };
    return [map[k] || map.frost];
}

export function getAlertFingerprint(alerts) {
    if (!alerts?.length) return '';
    const todayStr = new Date().toISOString().slice(0, 10);
    return `${todayStr}::${alerts.map((a) => `${a.id}:${a.severity}`).join('|')}`;
}

export function isAlertDismissed(fingerprint) {
    if (!fingerprint) return true;
    try {
        return localStorage.getItem(DISMISSED_ALERT_KEY) === fingerprint;
    } catch (_) {
        return false;
    }
}

export function dismissAlertFingerprint(fingerprint) {
    if (!fingerprint) return;
    try {
        localStorage.setItem(DISMISSED_ALERT_KEY, fingerprint);
    } catch (_) {}
}

// ── Severe Weather Floating Alert Popup (Apple HIG Alert/Notification Style) ─
export function SevereWeatherPopup({ alerts, city, onViewForecast, onDismiss }) {
    const { t } = useTranslation();
    if (!alerts?.length) return null;

    const primary = alerts[0];
    const extraCount = alerts.length - 1;
    const { title, desc } = getAlertCopy(primary, t);
    const PrimaryIcon = primary.Icon || AlertTriangle;
    const isDanger = primary.severity === 'danger';

    return createPortal(
        <div
            role="alert"
            aria-live="assertive"
            className="fixed top-[72px] right-3 sm:right-5 left-3 sm:left-auto z-[99998] sm:w-[376px] pointer-events-auto"
        >
            <div
                className="rounded-[22px] p-4 border shadow-[0_20px_50px_-14px_rgba(0,0,0,0.28)] backdrop-blur-2xl transition-all"
                style={{
                    background: 'var(--ui-glass-popover)',
                    borderColor: isDanger ? 'color-mix(in oklch, var(--status-danger) 42%, transparent)' : 'color-mix(in oklch, var(--status-warn) 42%, transparent)',
                }}
            >
                <div className="flex items-start gap-3">
                    <div
                        className="w-10 h-10 rounded-[14px] flex items-center justify-center shrink-0"
                        style={{
                            background: isDanger
                                ? 'color-mix(in oklch, var(--status-danger) 14%, transparent)'
                                : 'color-mix(in oklch, var(--status-warn) 14%, transparent)',
                            color: isDanger ? 'var(--status-danger)' : 'var(--status-warn)',
                        }}
                    >
                        <PrimaryIcon className="w-5 h-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                            <span
                                className="text-[10.5px] font-bold uppercase tracking-[0.06em]"
                                style={{ color: isDanger ? 'var(--status-danger)' : 'var(--status-warn)' }}
                            >
                                {city ? `${city} · ` : ''}{t('weather_apple.severe_badge', 'Alerte météo')}
                                {extraCount > 0 ? ` (+${extraCount})` : ''}
                            </span>
                            <button
                                type="button"
                                onClick={onDismiss}
                                aria-label={t('common.close', 'Fermer')}
                                className="w-7 h-7 -mr-1.5 -mt-1 rounded-full flex items-center justify-center text-[var(--ui-label-tertiary)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <p className="text-[14.5px] font-bold text-[var(--ui-label)] leading-snug mt-0.5">
                            {title}
                        </p>
                        <p className="text-[12.5px] text-[var(--ui-label-secondary)] leading-relaxed mt-0.5">
                            {desc}
                        </p>
                        <div className="flex items-center gap-2 mt-3">
                            <button
                                type="button"
                                onClick={onViewForecast}
                                className="h-9 px-3.5 rounded-full text-[12.5px] font-semibold cursor-pointer transition-all hover:brightness-95"
                                style={{
                                    background: 'var(--tenant-accent, var(--tenant-bg))',
                                    color: 'var(--tenant-accent-fg, #FFFFFF)',
                                }}
                            >
                                {t('weather_apple.view_forecast', 'Voir la météo')}
                            </button>
                            <button
                                type="button"
                                onClick={onDismiss}
                                className="h-9 px-3.5 rounded-full text-[12.5px] font-semibold text-[var(--ui-label-secondary)] bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.09] dark:hover:bg-white/[0.13] cursor-pointer transition-colors"
                            >
                                {t('weather_apple.got_it', 'Compris')}
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
}

// ── Apple HIG Weather Popover (Desktop/iPad) & Bottom Sheet (Mobile) ─────────
export default function HeaderWeatherPopover({
    open,
    anchorRef,
    city,
    forecast,
    alerts = [],
    loading = false,
    onClose,
    onRefreshGps,
}) {
    const { t, i18n } = useTranslation();
    const panelRef = useRef(null);
    const [pos, setPos] = useState({ top: 68, right: 20 });
    const [expandedDay, setExpandedDay] = useState(null);

    const localeMap = { fr: 'fr-FR', nl: 'nl-BE', ro: 'ro-RO', en: 'en-GB', de: 'de-DE' };
    const locale = localeMap[i18n.language] || 'fr-FR';

    // Position anchored popover directly below the header weather trigger
    const updatePosition = useCallback(() => {
        if (!anchorRef?.current) {
            setPos({ top: 68, right: 20 });
            return;
        }
        const rect = anchorRef.current.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
            setPos({ top: 68, right: 20 });
            return;
        }
        const rightOffset = Math.max(12, window.innerWidth - rect.right - 24);
        setPos({
            top: Math.round(rect.bottom + 10),
            right: Math.min(rightOffset, Math.max(12, window.innerWidth - 404)),
        });
    }, [anchorRef]);

    useEffect(() => {
        if (!open) {
            setExpandedDay(null);
            return;
        }
        updatePosition();
        window.addEventListener('resize', updatePosition);
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        const onMouseDown = (e) => {
            if (panelRef.current?.contains(e.target)) return;
            if (anchorRef?.current?.contains(e.target)) return;
            onClose?.();
        };
        window.addEventListener('keydown', onKey);
        document.addEventListener('mousedown', onMouseDown);
        return () => {
            window.removeEventListener('resize', updatePosition);
            window.removeEventListener('keydown', onKey);
            document.removeEventListener('mousedown', onMouseDown);
        };
    }, [open, updatePosition, onClose, anchorRef]);

    // Weekly thermal range for Apple Weather proportional bars
    const weekBounds = useMemo(() => {
        const days = forecast?.daily || [];
        if (!days.length) return { min: 0, max: 20, span: 20 };
        const min = Math.min(...days.map((d) => d.min));
        const max = Math.max(...days.map((d) => d.max));
        return { min, max, span: Math.max(1, max - min) };
    }, [forecast]);

    if (!open) return null;

    const cur = forecast?.current;
    const today = forecast?.daily?.[0];
    const visual = getWeatherVisual(cur?.code ?? 0);
    const HeroIcon = visual.Icon;

    const formatDayLabel = (dateStr, idx) => {
        if (idx === 0) return t('weather_apple.today', "Aujourd'hui");
        try {
            const d = new Date(`${dateStr}T12:00:00`);
            const raw = d.toLocaleDateString(locale, { weekday: 'short' });
            return raw.charAt(0).toUpperCase() + raw.slice(1).replace(/\.$/, '');
        } catch (_) {
            return dateStr;
        }
    };

    const formatHourLabel = (timeStr, idx) => {
        if (idx === 0) return t('weather_apple.now', 'Maint.');
        const hh = String(timeStr || '').slice(11, 13);
        return hh ? `${hh}h` : '—';
    };

    const content = (
        <div className="space-y-3.5">
            {/* 1. Apple Weather Hero Header */}
            <div className="flex items-start justify-between gap-3 px-0.5">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--tenant-accent, var(--tenant-bg))' }} />
                        <h3 className="text-[17px] font-bold tracking-tight text-[var(--ui-label)] truncate">
                            {city || 'Bruxelles'}
                        </h3>
                        <button
                            type="button"
                            onClick={onRefreshGps}
                            disabled={loading}
                            title={t('weather_apple.refresh_gps', 'Actualiser la position GPS')}
                            aria-label={t('weather_apple.refresh_gps', 'Actualiser la position GPS')}
                            className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--ui-label-tertiary)] hover:text-[var(--ui-label)] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer shrink-0"
                        >
                            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                        </button>
                    </div>
                    <p className="text-[13px] font-medium text-[var(--ui-label-secondary)] mt-0.5">
                        {t(`weather_apple.cond_${visual.key}`, visual.fallback)}
                    </p>
                    {today && (
                        <p className="text-[12px] font-semibold text-[var(--ui-label-tertiary)] tabular-nums mt-0.5">
                            {t('weather_apple.high_short', 'Max')} {today.max}° · {t('weather_apple.low_short', 'Min')} {today.min}°
                        </p>
                    )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                    <HeroIcon className={`w-9 h-9 ${visual.color}`} />
                    <span className="text-[44px] font-light leading-none tracking-[-0.04em] text-[var(--ui-label)] tabular-nums">
                        {cur ? `${cur.temp}°` : '—'}
                    </span>
                </div>
            </div>

            {/* 2. Active Severe Alerts (only shown if severe outdoor hazard exists) */}
            {alerts.length > 0 && (
                <div className="space-y-1.5">
                    {alerts.map((al) => {
                        const { title, desc } = getAlertCopy(al, t);
                        const AlIcon = al.Icon || AlertTriangle;
                        const isDanger = al.severity === 'danger';
                        return (
                            <div
                                key={al.id}
                                className="rounded-[14px] px-3 py-2.5 border flex items-start gap-2.5"
                                style={{
                                    background: isDanger
                                        ? 'color-mix(in oklch, var(--status-danger) 10%, var(--ui-surface))'
                                        : 'color-mix(in oklch, var(--status-warn) 10%, var(--ui-surface))',
                                    borderColor: isDanger
                                        ? 'color-mix(in oklch, var(--status-danger) 30%, transparent)'
                                        : 'color-mix(in oklch, var(--status-warn) 30%, transparent)',
                                }}
                            >
                                <AlIcon
                                    className="w-4 h-4 mt-0.5 shrink-0"
                                    style={{ color: isDanger ? 'var(--status-danger)' : 'var(--status-warn)' }}
                                />
                                <div className="min-w-0">
                                    <p
                                        className="text-[12px] font-bold leading-snug"
                                        style={{ color: isDanger ? 'var(--status-danger)' : 'var(--status-warn)' }}
                                    >
                                        {title}
                                    </p>
                                    <p className="text-[11.5px] text-[var(--ui-label-secondary)] leading-snug mt-0.5">
                                        {desc}
                                    </p>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* Loading state */}
            {!forecast && loading && (
                <div className="py-10 flex items-center justify-center gap-2 text-[13px] text-[var(--ui-label-tertiary)]">
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>{t('weather_apple.loading', 'Chargement des prévisions...')}</span>
                </div>
            )}

            {forecast && (
                <>
                    {/* 3. Hourly 24h Strip (Inset Grouped) */}
                    {forecast.hourly?.length > 0 && (
                        <div className="ui-inset-card !p-3">
                            <p className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-[var(--ui-label-tertiary)] mb-2">
                                {t('weather_apple.hourly_title', 'Prévisions heure par heure')}
                            </p>
                            <div className="flex items-center gap-1 overflow-x-auto pb-1 -mx-1 px-1 overscroll-contain">
                                {forecast.hourly.slice(0, 18).map((h, idx) => {
                                    const hv = getWeatherVisual(h.code);
                                    const HIcon = hv.Icon;
                                    const isNow = idx === 0;
                                    return (
                                        <div
                                            key={h.time || idx}
                                            className="flex flex-col items-center justify-between min-w-[46px] py-1.5 px-1 rounded-[12px] shrink-0 tabular-nums"
                                            style={isNow ? { background: 'var(--tenant-accent-soft)' } : undefined}
                                        >
                                            <span
                                                className="text-[11px] font-semibold"
                                                style={{ color: isNow ? 'var(--tenant-accent, var(--tenant-bg))' : 'var(--ui-label-secondary)' }}
                                            >
                                                {formatHourLabel(h.time, idx)}
                                            </span>
                                            <div className="my-1.5 flex flex-col items-center">
                                                <HIcon className={`w-4 h-4 ${hv.color}`} />
                                                <span className="text-[10px] font-bold text-sky-600 dark:text-sky-400 h-3.5 leading-3.5 mt-0.5">
                                                    {h.rainProb >= 20 ? `${h.rainProb}%` : ''}
                                                </span>
                                            </div>
                                            <span className="text-[13px] font-bold text-[var(--ui-label)]">
                                                {h.temp}°
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* 4. 7-Day Forecast (Apple Weather Proportional Thermal Bars) */}
                    {forecast.daily?.length > 0 && (
                        <div className="ui-inset-card !p-3">
                            <p className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-[var(--ui-label-tertiary)] mb-1.5">
                                {t('weather_apple.daily_title', 'Prévisions sur 7 jours')}
                            </p>
                            <div className="divide-y divide-[var(--ui-separator)]">
                                {forecast.daily.map((d, idx) => {
                                    const dv = getWeatherVisual(d.code);
                                    const DIcon = dv.Icon;
                                    const leftPct = Math.max(0, Math.min(100, ((d.min - weekBounds.min) / weekBounds.span) * 100));
                                    const widthPct = Math.max(10, Math.min(100 - leftPct, ((d.max - d.min) / weekBounds.span) * 100));
                                    const nowDotPct = idx === 0 && cur
                                        ? Math.max(leftPct, Math.min(leftPct + widthPct, ((cur.temp - weekBounds.min) / weekBounds.span) * 100))
                                        : null;
                                    const isExpanded = expandedDay === d.date;
                                    const hasFreeze = d.min <= 0;
                                    const barGradient = hasFreeze
                                        ? 'linear-gradient(90deg, #38BDF8 0%, #60A5FA 65%, #FBBF24 100%)'
                                        : (d.max >= 24
                                            ? 'linear-gradient(90deg, #FBBF24 0%, #F97316 65%, #EF4444 100%)'
                                            : 'linear-gradient(90deg, #60A5FA 0%, #34D399 55%, #FBBF24 100%)');

                                    return (
                                        <div key={d.date}>
                                            <button
                                                type="button"
                                                onClick={() => setExpandedDay(isExpanded ? null : d.date)}
                                                className="w-full py-2 flex items-center gap-2.5 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.03] rounded-lg px-1 -mx-1 transition-colors cursor-pointer"
                                            >
                                                <span className={`w-[58px] text-[13px] truncate shrink-0 ${idx === 0 ? 'font-bold text-[var(--ui-label)]' : 'font-semibold text-[var(--ui-label-secondary)]'}`}>
                                                    {formatDayLabel(d.date, idx)}
                                                </span>
                                                <div className="w-[46px] flex items-center gap-1 shrink-0">
                                                    <DIcon className={`w-4 h-4 shrink-0 ${dv.color}`} />
                                                    <span className="text-[10.5px] font-bold text-sky-600 dark:text-sky-400 tabular-nums">
                                                        {d.rainProb >= 25 ? `${d.rainProb}%` : ''}
                                                    </span>
                                                </div>
                                                <span className="w-[28px] text-right text-[12.5px] font-semibold text-[var(--ui-label-tertiary)] tabular-nums shrink-0">
                                                    {d.min}°
                                                </span>
                                                <div className="flex-1 h-[5px] rounded-full bg-black/[0.08] dark:bg-white/[0.12] relative overflow-visible">
                                                    <div
                                                        className="absolute top-0 bottom-0 rounded-full"
                                                        style={{
                                                            left: `${leftPct}%`,
                                                            width: `${widthPct}%`,
                                                            background: barGradient,
                                                        }}
                                                    />
                                                    {nowDotPct !== null && (
                                                        <span
                                                            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[7px] h-[7px] rounded-full bg-white border-[1.5px] border-black/40 shadow-xs"
                                                            style={{ left: `${nowDotPct}%` }}
                                                        />
                                                    )}
                                                </div>
                                                <span className="w-[28px] text-right text-[13px] font-bold text-[var(--ui-label)] tabular-nums shrink-0">
                                                    {d.max}°
                                                </span>
                                                <ChevronDown className={`w-3.5 h-3.5 text-[var(--ui-label-tertiary)] transition-transform shrink-0 ${isExpanded ? 'rotate-180' : ''}`} />
                                            </button>

                                            {isExpanded && (
                                                <div className="pb-2.5 pt-1 px-1 grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
                                                    <div className="rounded-lg bg-[var(--ui-surface)] px-2 py-1.5 border border-[var(--ui-separator)]">
                                                        <span className="block text-[10px] text-[var(--ui-label-tertiary)]">{t('weather_apple.wind', 'Vent')}</span>
                                                        <span className="font-bold text-[var(--ui-label)]">{d.windMax} km/h</span>
                                                        {d.gustsMax > d.windMax + 5 && (
                                                            <span className="block text-[10px] text-[var(--ui-label-tertiary)]">
                                                                {t('weather_apple.gusts_short', 'Raf.')} {d.gustsMax}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="rounded-lg bg-[var(--ui-surface)] px-2 py-1.5 border border-[var(--ui-separator)]">
                                                        <span className="block text-[10px] text-[var(--ui-label-tertiary)]">{t('weather_apple.precip', 'Pluie')}</span>
                                                        <span className="font-bold text-[var(--ui-label)]">{d.rainMm} mm</span>
                                                        <span className="block text-[10px] text-[var(--ui-label-tertiary)]">{d.rainProb}%</span>
                                                    </div>
                                                    <div className="rounded-lg bg-[var(--ui-surface)] px-2 py-1.5 border border-[var(--ui-separator)]">
                                                        <span className="block text-[10px] text-[var(--ui-label-tertiary)]">{t('weather_apple.sun', 'Soleil')}</span>
                                                        <span className="font-bold text-[var(--ui-label)]">
                                                            {d.sunrise && d.sunset ? `${d.sunrise}–${d.sunset}` : '—'}
                                                        </span>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* 5. Compact 2x2 Site Conditions Metrics (Inset Grouped) */}
                    {cur && (
                        <div className="grid grid-cols-2 gap-2 tabular-nums">
                            <div className="ui-inset-card !p-2.5 flex items-center gap-2.5">
                                <Thermometer className="w-4 h-4 text-[var(--ui-label-tertiary)] shrink-0" />
                                <div className="min-w-0">
                                    <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--ui-label-tertiary)]">
                                        {t('weather_apple.feels_like', 'Ressenti')}
                                    </span>
                                    <span className="text-[14px] font-bold text-[var(--ui-label)]">{cur.feelsLike}°C</span>
                                </div>
                            </div>
                            <div className="ui-inset-card !p-2.5 flex items-center gap-2.5">
                                <Wind className="w-4 h-4 text-[var(--ui-label-tertiary)] shrink-0" />
                                <div className="min-w-0">
                                    <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--ui-label-tertiary)]">
                                        {t('weather_apple.wind', 'Vent')}
                                    </span>
                                    <span className="text-[14px] font-bold text-[var(--ui-label)]">
                                        {cur.wind} km/h
                                        {cur.gusts > cur.wind + 8 ? (
                                            <span className="text-[11px] font-medium text-[var(--ui-label-tertiary)]"> ({cur.gusts})</span>
                                        ) : null}
                                    </span>
                                </div>
                            </div>
                            <div className="ui-inset-card !p-2.5 flex items-center gap-2.5">
                                <Droplets className="w-4 h-4 text-[var(--ui-label-tertiary)] shrink-0" />
                                <div className="min-w-0">
                                    <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--ui-label-tertiary)]">
                                        {t('weather_apple.humidity', 'Humidité')}
                                    </span>
                                    <span className="text-[14px] font-bold text-[var(--ui-label)]">{cur.humidity}%</span>
                                </div>
                            </div>
                            <div className="ui-inset-card !p-2.5 flex items-center gap-2.5">
                                {today?.sunrise ? (
                                    <Sunrise className="w-4 h-4 text-[var(--ui-label-tertiary)] shrink-0" />
                                ) : (
                                    <CloudRain className="w-4 h-4 text-[var(--ui-label-tertiary)] shrink-0" />
                                )}
                                <div className="min-w-0">
                                    <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--ui-label-tertiary)]">
                                        {today?.sunrise ? t('weather_apple.sun', 'Soleil') : t('weather_apple.precip', 'Pluie')}
                                    </span>
                                    <span className="text-[13px] font-bold text-[var(--ui-label)] whitespace-nowrap">
                                        {today?.sunrise && today?.sunset ? `${today.sunrise} · ${today.sunset}` : `${cur.rainMm} mm`}
                                    </span>
                                </div>
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );

    return createPortal(
        <>
            {/* Mobile backdrop (< 640px sheet per Apple HIG popovers.md) */}
            <div
                className="fixed inset-0 z-[99998] bg-black/35 backdrop-blur-[2px] sm:hidden"
                onClick={onClose}
            />

            {/* Desktop/iPad Popover (>= 640px) & Mobile Bottom Sheet (< 640px) */}
            <div
                ref={panelRef}
                role="dialog"
                aria-label={t('weather_apple.dialog_label', 'Prévisions météo')}
                className="fixed z-[99999] bottom-0 left-0 right-0 sm:bottom-auto sm:left-auto sm:w-[392px] max-h-[85vh] sm:max-h-[calc(100vh-92px)] overflow-y-auto overscroll-contain rounded-t-[26px] sm:rounded-[24px] p-4 border shadow-[0_24px_64px_-16px_rgba(0,0,0,0.28)] backdrop-blur-2xl"
                style={{
                    background: 'var(--ui-glass-popover)',
                    borderColor: 'var(--ui-glass-border)',
                    ...(typeof window !== 'undefined' && window.innerWidth >= 640
                        ? { top: `${pos.top}px`, right: `${pos.right}px` }
                        : {}),
                }}
            >
                {/* Mobile sheet grabber + Close */}
                <div className="flex items-center justify-between sm:hidden mb-2">
                    <div className="w-9 h-1 rounded-full bg-black/15 dark:bg-white/20 mx-auto" />
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label={t('common.close', 'Fermer')}
                        className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--ui-label-secondary)] bg-black/[0.05] dark:bg-white/[0.08] cursor-pointer"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                {content}
            </div>
        </>,
        document.body
    );
}
