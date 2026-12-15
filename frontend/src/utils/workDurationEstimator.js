/**
 * Smart Work Order Duration & Legal Truck Window Estimator (Single Source of Truth)
 * ---------------------------------------------------------------------------------
 * 1. Progressive On-Site Work Curve (small vs medium vs large sites):
 *    - 40 min fixed setup & hose washout per site
 *    - First 80 m² (small/tight rooms, corners, setup overhead): 1.00x rate (1.15 min/m² + 13.0 min/m³)
 *    - Next 120 m² (80–200 m², steady pump flow):               0.78x rate
 *    - Above 200 m² (large open areas / halls / slabs):         0.52x rate
 *    - Multiplied by each team's live auto-calibrated Flespi GPS work_factor (0.72..1.35)
 *
 * 2. Smart Road-Type Drive Estimator (City vs Village/Regional vs Highway/Autobahn):
 *    - Detects dense urban zones (Brussels 19 communes, Antwerpen, Gent, Liège, Charleroi, Namur, etc.)
 *    - Short urban trips (<16 km in city): ~32 km/h + urban access/traffic buffer
 *    - Regional / village trips (12–35 km): mixed regional/village (~46–60 km/h)
 *    - Long highway trips (>35 km): departure urban/regional + highway cruise (~76 km/h for 32T truck) + destination approach
 *    - Scaled gently by each team's live Flespi GPS speed ratio (0.88..1.12)
 *
 * 3. Configurable Truck Operating Window (default 07:00–20:00, editable in Admin Settings).
 */

export const DEFAULT_TRUCK_START_TIME = '07:00'
export const DEFAULT_TRUCK_END_TIME = '20:00'
export const DEFAULT_TRUCK_AVG_KMH = 50
export const DEFAULT_DEPOT_COORDS = { lat: 50.88243, lng: 4.39343 } // H&H Resources Brussels

export const DEFAULT_TRUCK_SCHEDULE = {
    startTime: DEFAULT_TRUCK_START_TIME,
    endTime: DEFAULT_TRUCK_END_TIME,
    avgTruckSpeedKmh: DEFAULT_TRUCK_AVG_KMH,
    speedByTeamId: {},
    workFactorByTeamId: {},
    teamSqmPerHour: {},
}

const ROAD_WINDING_FACTOR = 1.25
const DEFAULT_THICKNESS_CM = 7
const DEPOT_LABEL_RE = /^(baza|base|dépôt|depot)$/i

// Major congested Belgian & cross-border urban areas (heavy 32T truck city traffic, lights, tight access)
const MAJOR_CITY_RE = /\b(bruxelles|brussel|brussels|ixelles|elsene|anderlecht|uccle|ukkel|schaerbeek|schaarbeek|molenbeek|etterbeek|saint-gilles|sint-gillis|forest|vorst|woluwe|evere|jette|auderghem|oudergem|watermael|boitsfort|koekelberg|berchem-sainte-agathe|ganshoren|saint-josse|laeken|haren|neder-over-heembeek|anvers|antwerpen|borgerhout|berchem|deurne|merksem|wilrijk|hoboken|gent|gand|li[eè]ge|luik|charleroi|namur|namen|leuven|louvain|brugge|bruges|mons|bergen|mechelen|malines|aalst|alost|hasselt|kortrijk|courtrai|oostende|ostende|tournai|doornik|verviers|seraing|lille|luxembourg)\b/i

const BRUSSELS_CENTER = { lat: 50.8503, lng: 4.3517 }

export function parseHHMMToMinutes(hhmm, fallbackMinutes = 7 * 60) {
    if (typeof hhmm !== 'string' || !hhmm.includes(':')) return fallbackMinutes
    const [hStr, mStr] = hhmm.trim().split(':')
    const h = parseInt(hStr, 10)
    const m = parseInt(mStr, 10)
    if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
        return fallbackMinutes
    }
    return h * 60 + m
}

export function normalizeTruckSchedule(schedule = null) {
    const startTime = (schedule?.startTime || schedule?.truck_work_start_time || DEFAULT_TRUCK_START_TIME).trim()
    const endTime = (schedule?.endTime || schedule?.truck_work_end_time || DEFAULT_TRUCK_END_TIME).trim()
    const rawSpeed = parseFloat(schedule?.avgTruckSpeedKmh ?? schedule?.avg_truck_speed_kmh ?? DEFAULT_TRUCK_AVG_KMH)
    const avgTruckSpeedKmh = Number.isFinite(rawSpeed) && rawSpeed >= 25 && rawSpeed <= 95 ? rawSpeed : DEFAULT_TRUCK_AVG_KMH

    const startMinutes = parseHHMMToMinutes(startTime, 7 * 60)
    const rawEndMinutes = parseHHMMToMinutes(endTime, 20 * 60)
    const endMinutes = rawEndMinutes > startMinutes ? rawEndMinutes : startMinutes + 13 * 60
    const maxWindowMinutes = endMinutes - startMinutes

    const startLabel = `${String(Math.floor(startMinutes / 60)).padStart(2, '0')}:${String(startMinutes % 60).padStart(2, '0')}`
    const endLabel = `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}`

    const speedByTeamId = schedule?.speedByTeamId || schedule?.speed_by_team_id || {}
    const workFactorByTeamId = schedule?.workFactorByTeamId || schedule?.work_factor_by_team_id || {}
    const teamSqmPerHour = schedule?.teamSqmPerHour || schedule?.team_sqm_per_hour || {}

    return {
        startTime: startLabel,
        endTime: endLabel,
        windowLabel: `${startLabel}–${endLabel}`,
        startMinutes,
        endMinutes,
        maxWindowMinutes,
        formattedMaxWindow: formatMinutesHM(maxWindowMinutes),
        avgTruckSpeedKmh,
        speedByTeamId,
        workFactorByTeamId,
        teamSqmPerHour,
    }
}

export function resolveTeamDynamics(teamId, schedCfg) {
    const tid = teamId ? String(teamId) : ''
    const fleetAvg = schedCfg?.avgTruckSpeedKmh || DEFAULT_TRUCK_AVG_KMH
    const rawTeamSpeed = tid ? parseFloat(schedCfg?.speedByTeamId?.[tid]) : NaN
    const hasTeamSpeed = Number.isFinite(rawTeamSpeed) && rawTeamSpeed >= 25 && rawTeamSpeed <= 95
    const speedKmh = hasTeamSpeed ? rawTeamSpeed : fleetAvg
    // Relative driving pace multiplier for this team compared to fleet baseline (clamped safely 0.88..1.12)
    const speedRatio = hasTeamSpeed && fleetAvg > 0
        ? Math.max(0.88, Math.min(1.12, speedKmh / fleetAvg))
        : 1.0

    const rawFactor = tid ? parseFloat(schedCfg?.workFactorByTeamId?.[tid]) : NaN
    const hasTeamFactor = Number.isFinite(rawFactor) && rawFactor >= 0.72 && rawFactor <= 1.35
    const workFactor = hasTeamFactor ? rawFactor : 1.0

    const rawSqmH = tid ? parseFloat(schedCfg?.teamSqmPerHour?.[tid]) : NaN
    const sqmPerHour = Number.isFinite(rawSqmH) && rawSqmH > 0 ? rawSqmH : null

    return {
        speedKmh,
        speedRatio,
        workFactor,
        sqmPerHour,
        isTeamCalibrated: hasTeamSpeed || hasTeamFactor,
    }
}

export function haversineKm(lat1, lng1, lat2, lng2) {
    const la1 = parseFloat(lat1)
    const lo1 = parseFloat(lng1)
    const la2 = parseFloat(lat2)
    const lo2 = parseFloat(lng2)
    if (!Number.isFinite(la1) || !Number.isFinite(lo1) || !Number.isFinite(la2) || !Number.isFinite(lo2)) {
        return null
    }
    const R = 6371
    const dLat = ((la2 - la1) * Math.PI) / 180
    const dLon = ((lo2 - lo1) * Math.PI) / 180
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos((la1 * Math.PI) / 180) *
            Math.cos((la2 * Math.PI) / 180) *
            Math.sin(dLon / 2) *
            Math.sin(dLon / 2)
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export function formatMinutesHM(totalMinutes) {
    const mins = Math.max(0, Math.round(Number(totalMinutes) || 0))
    if (mins === 0) return '0 min'
    const h = Math.floor(mins / 60)
    const m = mins % 60
    if (h === 0) return `${m} min`
    if (m === 0) return `${h}h`
    return `${h}h ${String(m).padStart(2, '0')}m`
}

export function formatEstimatedEndClock(totalMinutes, startMinutes = 7 * 60) {
    const endMins = startMinutes + Math.max(0, Math.round(Number(totalMinutes) || 0))
    const hours = Math.floor(endMins / 60)
    const mins = endMins % 60
    if (hours >= 24) {
        const nextDayH = hours - 24
        return `${String(nextDayH).padStart(2, '0')}:${String(mins).padStart(2, '0')} (+1j)`
    }
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
}

export function extractOrderDimensions(wo) {
    if (!wo) return { surfaceM2: 0, volumeM3: 0, avgThicknessCm: 0, sizeTier: 'small' }

    let surfaceM2 = 0
    let volumeM3 = 0
    const vols = Array.isArray(wo.volumes) ? wo.volumes : []

    if (vols.length > 0) {
        for (const v of vols) {
            if (!v || typeof v !== 'object') continue
            const q = parseFloat(v.quantity) || 0
            if (q <= 0) continue
            const rawTh = parseFloat(v.thickness)
            const th = Number.isFinite(rawTh) && rawTh > 0 ? rawTh : DEFAULT_THICKNESS_CM
            surfaceM2 += q
            volumeM3 += q * (th / 100)
        }
    }

    if (surfaceM2 <= 0) {
        const fallbackSurf = parseFloat(wo.surface_area) || parseFloat(wo.surface) || parseFloat(wo.surface_m2) || 0
        if (fallbackSurf > 0) {
            const rawTh = parseFloat(wo.thickness) || parseFloat(wo.thickness_cm)
            const th = Number.isFinite(rawTh) && rawTh > 0 ? rawTh : DEFAULT_THICKNESS_CM
            surfaceM2 = fallbackSurf
            volumeM3 = fallbackSurf * (th / 100)
        }
    }

    const avgThicknessCm = surfaceM2 > 0 ? Math.round(((volumeM3 / surfaceM2) * 100) * 10) / 10 : 0
    const sizeTier = surfaceM2 > 200 ? 'large' : (surfaceM2 > 80 ? 'medium' : 'small')
    return {
        surfaceM2: Math.round(surfaceM2 * 10) / 10,
        volumeM3: Math.round(volumeM3 * 100) / 100,
        avgThicknessCm,
        sizeTier,
    }
}

/**
 * Progressive on-site work duration (small vs medium vs large sites):
 *   - Setup + hose washout: 40 min
 *   - 0..80 m²   -> 1.00x (tight rooms, corners)
 *   - 80..200 m² -> 0.78x (steady pump flow)
 *   - >200 m²    -> 0.52x (large open slab/hall continuous pumping)
 */
export function computeProgressiveBaselineMinutes(surfaceM2, volumeM3) {
    if (surfaceM2 <= 0) return 0
    const avgThMeters = volumeM3 > 0 ? (volumeM3 / surfaceM2) : (DEFAULT_THICKNESS_CM / 100)
    const perSqmRate = 1.15 + avgThMeters * 13.0 // min per m² at full thickness

    const tier1 = Math.min(surfaceM2, 80)
    const tier2 = Math.max(0, Math.min(surfaceM2 - 80, 120))
    const tier3 = Math.max(0, surfaceM2 - 200)

    return 40 + (tier1 * 1.0 + tier2 * 0.78 + tier3 * 0.52) * perSqmRate
}

export function estimateOnSiteWorkMinutes(wo, workFactor = 1.0) {
    const { surfaceM2, volumeM3 } = extractOrderDimensions(wo)
    if (surfaceM2 <= 0) return 0
    const safeFactor = Number.isFinite(workFactor) && workFactor >= 0.72 && workFactor <= 1.35 ? workFactor : 1.0
    const raw = computeProgressiveBaselineMinutes(surfaceM2, volumeM3) * safeFactor
    return Math.max(40, Math.round(raw / 5) * 5)
}

function getOrderCoords(wo) {
    const lat = parseFloat(wo?.site_latitude ?? wo?.site_lat)
    const lng = parseFloat(wo?.site_longitude ?? wo?.site_lng)
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
        return { lat, lng }
    }
    return null
}

function isUrbanDestination(address, coords) {
    if (address && MAJOR_CITY_RE.test(String(address))) return true
    if (coords) {
        const dBxl = haversineKm(coords.lat, coords.lng, BRUSSELS_CENTER.lat, BRUSSELS_CENTER.lng)
        if (dBxl != null && dBxl <= 10.5) return true
    }
    return false
}

function estimateRoadKmBetween(fromCoords, toCoords) {
    if (!fromCoords || !toCoords) return 0
    const straight = haversineKm(fromCoords.lat, fromCoords.lng, toCoords.lat, toCoords.lng)
    if (straight == null || !Number.isFinite(straight)) return 0
    return Math.round(straight * ROAD_WINDING_FACTOR)
}

/**
 * Smart road-type drive duration for one leg (City vs Village/Regional vs Highway/Autobahn).
 * Returns { minutes, roadProfile: 'city' | 'village' | 'highway_city' | 'highway_village', effectiveKmh }.
 */
export function estimateLegDriveDetails(legKm, { fromUrban = true, toUrban = false, speedRatio = 1.0 } = {}) {
    const km = Math.max(0, Number(legKm) || 0)
    if (km <= 0) return { minutes: 0, roadProfile: toUrban ? 'city' : 'village', effectiveKmh: 0 }

    const ratio = Math.max(0.88, Math.min(1.12, Number(speedRatio) || 1.0))
    const cityKmh = 33 * ratio
    const villageKmh = 46 * ratio
    const regionalKmh = 58 * ratio
    const highwayKmh = 76 * ratio

    let rawMinutes = 0
    let roadProfile = 'village'

    if (km <= 15) {
        // Short urban or local village leg
        if (fromUrban && toUrban) {
            rawMinutes = (km / cityKmh) * 60 + 8 // city lights & truck approach
            roadProfile = 'city'
        } else if (fromUrban || toUrban) {
            rawMinutes = (km / ((cityKmh + villageKmh) / 2)) * 60 + 5
            roadProfile = toUrban ? 'city' : 'village'
        } else {
            rawMinutes = (km / villageKmh) * 60 + 3
            roadProfile = 'village'
        }
    } else if (km <= 35) {
        // Regional / inter-village leg (departure approach + regional roads + arrival approach)
        const depKm = 5
        const arrKm = 5
        const midKm = Math.max(0, km - depKm - arrKm)
        const depMin = (depKm / (fromUrban ? 38 * ratio : villageKmh)) * 60
        const arrMin = (arrKm / (toUrban ? cityKmh : villageKmh)) * 60
        const midMin = (midKm / regionalKmh) * 60
        rawMinutes = depMin + midMin + arrMin + (toUrban ? 6 : 2)
        roadProfile = toUrban ? 'city' : 'village'
    } else {
        // Highway / Autobahn leg (> 35 km): departure -> highway cruise (76 km/h) -> destination approach
        const depKm = 6
        const arrKm = 6
        const highwayKm = Math.max(0, km - depKm - arrKm)
        const depMin = (depKm / (fromUrban ? 40 * ratio : villageKmh)) * 60
        const highwayMin = (highwayKm / highwayKmh) * 60
        const arrMin = (arrKm / (toUrban ? cityKmh : villageKmh)) * 60
        rawMinutes = depMin + highwayMin + arrMin + (toUrban ? 6 : 2)
        roadProfile = toUrban ? 'highway_city' : 'highway_village'
    }

    const minutes = Math.max(5, Math.round(rawMinutes))
    const effectiveKmh = Math.round((km / (minutes / 60)))
    return { minutes, roadProfile, effectiveKmh }
}

function extractSavedLegAndReturnKm(wo, orderIndex, depotCoords) {
    const segs = Array.isArray(wo?.route_segments) ? wo.route_segments : []
    let inboundKm = 0
    let returnKm = 0

    if (segs.length > 0) {
        const nonReturnSeg = segs.find(s => s && parseFloat(s.km) > 0 && !DEPOT_LABEL_RE.test(String(s.to || '').trim()))
        const returnSeg = segs.find(s => s && parseFloat(s.km) > 0 && DEPOT_LABEL_RE.test(String(s.to || '').trim()))
        if (nonReturnSeg) inboundKm = Math.round(parseFloat(nonReturnSeg.km) || 0)
        if (returnSeg) returnKm = Math.round(parseFloat(returnSeg.km) || 0)
    }

    if (inboundKm === 0) {
        const rawRoute = parseFloat(wo?.route_distance_km) || 0
        const priceOneWay = parseFloat(wo?.prices?.distance_km) || 0
        if (orderIndex === 0) {
            if (priceOneWay > 0) {
                inboundKm = Math.round(priceOneWay)
            } else if (rawRoute > 0) {
                inboundKm = Math.round(rawRoute / 2)
            }
        } else if (rawRoute > 0) {
            inboundKm = Math.round(rawRoute / 2)
        }
    }

    if (returnKm === 0) {
        const priceOneWay = parseFloat(wo?.prices?.distance_km) || 0
        if (priceOneWay > 0) {
            returnKm = Math.round(priceOneWay)
        } else {
            const coords = getOrderCoords(wo)
            if (coords) {
                returnKm = estimateRoadKmBetween(coords, depotCoords)
            } else if (inboundKm > 0 && orderIndex === 0) {
                returnKm = inboundKm
            }
        }
    }

    return { inboundKm, returnKm }
}

/**
 * Estimate duration for a single standalone work order (smart progressive work + smart road-type round-trip).
 */
export function estimateSingleOrderDuration(wo, options = {}) {
    const depotCoords = options?.depotCoords || DEFAULT_DEPOT_COORDS
    const schedCfg = normalizeTruckSchedule(options?.schedule || options)
    const teamId = options?.teamId || wo?.assigned_team_id || wo?.team?.id || null
    const teamDyn = resolveTeamDynamics(teamId, schedCfg)

    const dims = extractOrderDimensions(wo)
    const workMinutes = estimateOnSiteWorkMinutes(wo, teamDyn.workFactor)

    const coords = getOrderCoords(wo)
    const address = wo?.site_address || wo?.site?.address || wo?.address || ''
    const destUrban = isUrbanDestination(address, coords)

    let oneWayKm = parseFloat(wo?.prices?.distance_km) || 0
    if (oneWayKm <= 0 && parseFloat(wo?.route_distance_km) > 0) {
        oneWayKm = parseFloat(wo.route_distance_km) / 2
    }
    if (oneWayKm <= 0 && coords) {
        oneWayKm = estimateRoadKmBetween(depotCoords, coords)
    }

    const outbound = estimateLegDriveDetails(oneWayKm, { fromUrban: true, toUrban: destUrban, speedRatio: teamDyn.speedRatio })
    const inbound = estimateLegDriveDetails(oneWayKm, { fromUrban: destUrban, toUrban: true, speedRatio: teamDyn.speedRatio })
    const roundTripKm = Math.round(oneWayKm * 2)
    const driveMinutes = outbound.minutes + inbound.minutes
    const effectiveSpeedKmh = driveMinutes > 0 ? Math.round(roundTripKm / (driveMinutes / 60)) : Math.round(teamDyn.speedKmh)

    const totalMinutes = workMinutes + driveMinutes
    const exceedsLegalWindow = totalMinutes > schedCfg.maxWindowMinutes
    const overtimeMinutes = Math.max(0, totalMinutes - schedCfg.maxWindowMinutes)

    return {
        ...dims,
        workMinutes,
        oneWayKm: Math.round(oneWayKm),
        roundTripKm,
        driveKm: roundTripKm,
        driveMinutes,
        roadProfile: outbound.roadProfile,
        effectiveSpeedKmh,
        totalMinutes,
        startTime: schedCfg.startTime,
        endTime: schedCfg.endTime,
        windowLabel: schedCfg.windowLabel,
        maxWindowMinutes: schedCfg.maxWindowMinutes,
        formattedMaxWindow: schedCfg.formattedMaxWindow,
        avgTruckSpeedKmh: effectiveSpeedKmh || teamDyn.speedKmh,
        usedWorkFactor: teamDyn.workFactor,
        teamSqmPerHour: teamDyn.sqmPerHour,
        isTeamCalibrated: teamDyn.isTeamCalibrated,
        exceedsLegalWindow,
        overtimeMinutes,
        formattedOvertime: formatMinutesHM(overtimeMinutes),
        formattedWork: formatMinutesHM(workMinutes),
        formattedDrive: formatMinutesHM(driveMinutes),
        formattedTotal: formatMinutesHM(totalMinutes),
    }
}

/**
 * Evaluate a team's full day schedule (Depot -> Job 1 -> Job 2 -> ... -> Depot)
 * with smart small/medium/large work scaling + city/village/highway road segments
 * + configurable truck operating window + per-team Flespi auto-calibration.
 */
export function evaluateTeamDaySchedule(existingOrders = [], options = {}) {
    const { candidateOrder = null, depotCoords = DEFAULT_DEPOT_COORDS, schedule = null } = options
    const schedCfg = normalizeTruckSchedule(schedule || options)

    const merged = []
    const seenIds = new Set()

    const candidateId = candidateOrder?.id ? String(candidateOrder.id) : '__candidate__'
    const rawList = Array.isArray(existingOrders) ? existingOrders : []

    for (const wo of rawList) {
        if (!wo) continue
        if (wo.status === 'cancelled' || wo.status === 'deleted') continue
        const idStr = String(wo.id)
        if (candidateOrder && candidateOrder.id && idStr === String(candidateOrder.id)) continue
        if (seenIds.has(idStr)) continue
        seenIds.add(idStr)
        merged.push(wo)
    }

    if (candidateOrder && candidateOrder.status !== 'cancelled' && candidateOrder.status !== 'deleted') {
        merged.push({ ...candidateOrder, id: candidateOrder.id || candidateId })
    }

    merged.sort((a, b) => {
        const tA = a.start_time ? String(a.start_time) : schedCfg.startTime
        const tB = b.start_time ? String(b.start_time) : schedCfg.startTime
        return tA.localeCompare(tB)
    })

    let totalWorkMinutes = 0
    let totalDriveKm = 0
    let totalDriveMinutes = 0
    const byOrderId = {}

    let prevCoords = depotCoords
    let prevUrban = true // Brussels depot
    const jobCount = merged.length
    const resolvedTeamId = options?.teamId || candidateOrder?.assigned_team_id || merged.find(o => o.assigned_team_id)?.assigned_team_id || null
    const teamDyn = resolveTeamDynamics(resolvedTeamId, schedCfg)

    merged.forEach((wo, idx) => {
        const dims = extractOrderDimensions(wo)
        const workMinutes = estimateOnSiteWorkMinutes(wo, teamDyn.workFactor)
        const currCoords = getOrderCoords(wo)
        const currAddress = wo?.site_address || wo?.site?.address || wo?.address || ''
        const currUrban = isUrbanDestination(currAddress, currCoords)
        const { inboundKm: savedInboundKm, returnKm: savedReturnKm } = extractSavedLegAndReturnKm(wo, idx, depotCoords)

        let legKm = 0
        if (idx === 0) {
            legKm = savedInboundKm > 0 ? savedInboundKm : estimateRoadKmBetween(depotCoords, currCoords)
        } else {
            const coordLegKm = estimateRoadKmBetween(prevCoords, currCoords)
            legKm = savedInboundKm > 0 && !wo.__isUnsaved ? savedInboundKm : (coordLegKm || savedInboundKm)
        }

        const legDrive = estimateLegDriveDetails(legKm, {
            fromUrban: prevUrban,
            toUrban: currUrban,
            speedRatio: teamDyn.speedRatio,
        })

        let returnKm = 0
        let returnDrive = { minutes: 0, roadProfile: 'village', effectiveKmh: 0 }
        if (idx === jobCount - 1) {
            returnKm = savedReturnKm > 0 ? savedReturnKm : estimateRoadKmBetween(currCoords, depotCoords)
            returnDrive = estimateLegDriveDetails(returnKm, {
                fromUrban: currUrban,
                toUrban: true,
                speedRatio: teamDyn.speedRatio,
            })
        }

        totalWorkMinutes += workMinutes
        totalDriveKm += legKm + returnKm
        totalDriveMinutes += legDrive.minutes + returnDrive.minutes

        const cardDriveKm = legKm + returnKm
        const cardDriveMinutes = legDrive.minutes + returnDrive.minutes
        const cardTotalMinutes = workMinutes + cardDriveMinutes
        const cardEffKmh = cardDriveMinutes > 0 ? Math.round(cardDriveKm / (cardDriveMinutes / 60)) : Math.round(teamDyn.speedKmh)

        byOrderId[String(wo.id)] = {
            ...dims,
            orderIndex: idx,
            jobCount,
            workMinutes,
            legKm,
            legDriveMinutes: legDrive.minutes,
            returnKm,
            returnDriveMinutes: returnDrive.minutes,
            driveKm: cardDriveKm,
            driveMinutes: cardDriveMinutes,
            roadProfile: legDrive.roadProfile,
            effectiveSpeedKmh: cardEffKmh,
            cardTotalMinutes,
            formattedWork: formatMinutesHM(workMinutes),
            formattedDrive: formatMinutesHM(cardDriveMinutes),
            formattedTotal: formatMinutesHM(cardTotalMinutes),
        }

        if (currCoords) prevCoords = currCoords
        prevUrban = currUrban
    })

    const totalMinutes = totalWorkMinutes + totalDriveMinutes
    const exceedsLegalWindow = totalMinutes > schedCfg.maxWindowMinutes
    const overtimeMinutes = Math.max(0, totalMinutes - schedCfg.maxWindowMinutes)
    const estimatedEndClock = formatEstimatedEndClock(totalMinutes, schedCfg.startMinutes)
    const fillPercent = Math.min(100, Math.round((totalMinutes / schedCfg.maxWindowMinutes) * 100))

    Object.keys(byOrderId).forEach(k => {
        byOrderId[k].teamTotalMinutes = totalMinutes
        byOrderId[k].teamTotalWorkMinutes = totalWorkMinutes
        byOrderId[k].teamTotalDriveMinutes = totalDriveMinutes
        byOrderId[k].teamTotalDriveKm = totalDriveKm
        byOrderId[k].estimatedEndClock = estimatedEndClock
        byOrderId[k].exceedsLegalWindow = exceedsLegalWindow
        byOrderId[k].overtimeMinutes = overtimeMinutes
        byOrderId[k].startTime = schedCfg.startTime
        byOrderId[k].endTime = schedCfg.endTime
        byOrderId[k].windowLabel = schedCfg.windowLabel
        byOrderId[k].formattedMaxWindow = schedCfg.formattedMaxWindow
        byOrderId[k].avgTruckSpeedKmh = byOrderId[k].effectiveSpeedKmh || teamDyn.speedKmh
        byOrderId[k].usedWorkFactor = teamDyn.workFactor
        byOrderId[k].teamSqmPerHour = teamDyn.sqmPerHour
        byOrderId[k].isTeamCalibrated = teamDyn.isTeamCalibrated
        byOrderId[k].formattedTeamTotal = formatMinutesHM(totalMinutes)
        byOrderId[k].formattedOvertime = formatMinutesHM(overtimeMinutes)
    })

    return {
        jobCount,
        totalWorkMinutes,
        totalDriveMinutes,
        totalDriveKm,
        totalMinutes,
        startTime: schedCfg.startTime,
        endTime: schedCfg.endTime,
        windowLabel: schedCfg.windowLabel,
        maxWindowMinutes: schedCfg.maxWindowMinutes,
        formattedMaxWindow: schedCfg.formattedMaxWindow,
        avgTruckSpeedKmh: teamDyn.speedKmh,
        usedWorkFactor: teamDyn.workFactor,
        teamSqmPerHour: teamDyn.sqmPerHour,
        isTeamCalibrated: teamDyn.isTeamCalibrated,
        estimatedEndClock,
        exceedsLegalWindow,
        overtimeMinutes,
        fillPercent,
        formattedWork: formatMinutesHM(totalWorkMinutes),
        formattedDrive: formatMinutesHM(totalDriveMinutes),
        formattedTotal: formatMinutesHM(totalMinutes),
        formattedOvertime: formatMinutesHM(overtimeMinutes),
        byOrderId,
    }
}
