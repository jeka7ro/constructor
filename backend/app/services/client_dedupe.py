"""
Safe Client Deduplication & Atomic Merge Service.

Guarantees zero data loss across all tables referencing saas_app.clients:
  - saas_app.work_orders (client_id, and client_name ONLY on non-invoiced rows)
  - saas_app.construction_sites (client_id)
  - saas_app.admins (client_id — partner accounts)
  - saas_app.pricing_settings (client_id — CASCADE FK, preserved or conflict-guarded)

Never touches WorkOrder.prices, proforma_data, invoice_number, photos, or sends
any email/WhatsApp notifications.
"""
from collections import defaultdict
from datetime import datetime
from difflib import SequenceMatcher
import re
import unicodedata
from typing import Dict, List, Optional, Set, Tuple

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import Admin, Client, ConstructionSite, PricingSetting, WorkOrder


LEGAL_SUFFIXES_RE = re.compile(
    r"\b(bvba|sprl|srl|bv|nv|sa|snc|vof|gmbh|sarl|sas|eurl|commv|asbl|vzw)\b"
)
DEVIS_SUFFIX_RE = re.compile(r"\b(devis|dev)\s*[-#:]?\s*\d+\b")
DEVIS_ATTACHED_RE = re.compile(r"(devis|dev)\s*[-#:]?\s*\d+", re.IGNORECASE)


def normalize_name(name: Optional[str]) -> str:
    if not name:
        return ""
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii").lower()
    s = DEVIS_SUFFIX_RE.sub(" ", s)
    s = DEVIS_ATTACHED_RE.sub(" ", s)
    s = LEGAL_SUFFIXES_RE.sub(" ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    return s


def normalize_phone(phone: Optional[str]) -> str:
    if not phone:
        return ""
    digits = re.sub(r"\D", "", phone)
    if len(digits) < 8:
        return ""
    # Reject obviously dummy phones like 000000000
    if len(set(digits[-9:])) <= 2:
        return ""
    return digits[-9:]


def normalize_email(email: Optional[str]) -> str:
    e = (email or "").strip().lower()
    if "@" not in e:
        return ""
    return e


def normalize_cui(cui: Optional[str]) -> str:
    if not cui:
        return ""
    clean = re.sub(r"[^A-Za-z0-9]", "", cui).upper()
    if len(clean) < 6:
        return ""
    digits_only = re.sub(r"\D", "", clean)
    if digits_only and len(set(digits_only)) <= 2:
        return ""
    return clean


def _get_client_stats(db: Session, client_ids: List[str]) -> Dict[str, dict]:
    if not client_ids:
        return {}

    wo_total = dict(
        db.query(WorkOrder.client_id, func.count(WorkOrder.id))
        .filter(WorkOrder.client_id.in_(client_ids))
        .group_by(WorkOrder.client_id)
        .all()
    )
    wo_invoiced = dict(
        db.query(WorkOrder.client_id, func.count(WorkOrder.id))
        .filter(WorkOrder.client_id.in_(client_ids), WorkOrder.is_invoiced == True)
        .group_by(WorkOrder.client_id)
        .all()
    )
    sites = dict(
        db.query(ConstructionSite.client_id, func.count(ConstructionSite.id))
        .filter(ConstructionSite.client_id.in_(client_ids))
        .group_by(ConstructionSite.client_id)
        .all()
    )
    pricing = dict(
        db.query(PricingSetting.client_id, func.count(PricingSetting.id))
        .filter(PricingSetting.client_id.in_(client_ids))
        .group_by(PricingSetting.client_id)
        .all()
    )
    partner_admins = dict(
        db.query(Admin.client_id, func.count(Admin.id))
        .filter(Admin.client_id.in_(client_ids))
        .group_by(Admin.client_id)
        .all()
    )

    out: Dict[str, dict] = {}
    for cid in client_ids:
        out[cid] = {
            "work_orders_count": int(wo_total.get(cid, 0)),
            "invoiced_count": int(wo_invoiced.get(cid, 0)),
            "sites_count": int(sites.get(cid, 0)),
            "has_pricing": int(pricing.get(cid, 0)) > 0,
            "partner_admins_count": int(partner_admins.get(cid, 0)),
        }
    return out


def _completeness_score(client: Client) -> int:
    score = 0
    for field in ("cui", "reg_com", "phone", "email", "address", "contact_person", "iban"):
        if getattr(client, field, None):
            score += 1
    if client.is_favorite:
        score += 1
    return score


def _suggest_primary_id(clients: List[Client], stats: Dict[str, dict]) -> str:
    def rank_key(c: Client):
        st = stats.get(c.id, {})
        return (
            1 if st.get("has_pricing") else 0,
            1 if st.get("partner_admins_count", 0) > 0 else 0,
            st.get("work_orders_count", 0),
            _completeness_score(c),
            -(c.created_at.timestamp() if c.created_at else 0),
        )

    best = max(clients, key=rank_key)
    return best.id


def _serialize_candidate(c: Client, stats: Dict[str, dict]) -> dict:
    st = stats.get(c.id, {})
    return {
        "id": c.id,
        "name": c.name,
        "cui": c.cui,
        "reg_com": c.reg_com,
        "phone": c.phone,
        "email": c.email,
        "address": c.address,
        "contact_person": c.contact_person,
        "is_active": bool(c.is_active),
        "is_favorite": bool(c.is_favorite),
        "created_at": c.created_at.isoformat() if c.created_at else None,
        "work_orders_count": st.get("work_orders_count", 0),
        "invoiced_count": st.get("invoiced_count", 0),
        "sites_count": st.get("sites_count", 0),
        "has_pricing": st.get("has_pricing", False),
        "partner_admins_count": st.get("partner_admins_count", 0),
    }


def _get_internal_admin_emails(db: Session, org_id: Optional[str]) -> Set[str]:
    q = db.query(Admin.email)
    if org_id:
        q = q.filter((Admin.organization_id == org_id) | (Admin.organization_id == None))
    return {normalize_email(row[0]) for row in q.all() if row[0]}


def find_duplicate_groups(db: Session, org_id: Optional[str]) -> dict:
    """
    Detect exact and similar duplicate client groups without transitive chaining
    through internal admin test emails/phones.
    """
    query = db.query(Client).filter(Client.is_active == True)
    if org_id:
        query = query.filter(Client.organization_id == org_id)
    clients = query.all()

    if len(clients) < 2:
        return {
            "exact_groups": [],
            "similar_groups": [],
            "total_exact_groups": 0,
            "total_similar_groups": 0,
        }

    # Group strictly per organization_id (critical for SUPER_ADMIN with org_id=None)
    clients_by_org: Dict[str, List[Client]] = defaultdict(list)
    for c in clients:
        clients_by_org[c.organization_id].append(c)

    all_ids = [c.id for c in clients]
    stats = _get_client_stats(db, all_ids)
    internal_emails = _get_internal_admin_emails(db, org_id)

    exact_groups_out: List[dict] = []
    similar_groups_out: List[dict] = []
    exact_pair_keys: Set[Tuple[str, str]] = set()
    seen_exact_sets: Set[frozenset] = set()
    seen_similar_sets: Set[frozenset] = set()

    for cur_org_id, org_clients in clients_by_org.items():
        if len(org_clients) < 2:
            continue

        norm_names = {c.id: normalize_name(c.name) for c in org_clients}
        by_name: Dict[str, List[Client]] = defaultdict(list)
        by_cui: Dict[str, List[Client]] = defaultdict(list)
        by_phone: Dict[str, List[Client]] = defaultdict(list)
        by_email: Dict[str, List[Client]] = defaultdict(list)

        for c in org_clients:
            nn = norm_names[c.id]
            if nn:
                by_name[nn].append(c)
            nc = normalize_cui(c.cui)
            if nc:
                by_cui[nc].append(c)
            np = normalize_phone(c.phone)
            if np:
                by_phone[np].append(c)
            ne = normalize_email(c.email)
            if ne:
                by_email[ne].append(c)

        # Build exact groups WITHOUT transitive blob-chaining across unrelated test entries:
        # 1) Same normalized name is ALWAYS an exact group.
        # 2) Same CUI/phone/email forms an exact group only if not an internal admin email
        #    and shared by <= 5 clients (prevents chaining 30 test clients onto real clients).
        group_map: Dict[frozenset, Tuple[List[Client], Set[str]]] = {}

        def register_exact_bucket(bucket_clients: List[Client], reason_code: str):
            if len(bucket_clients) < 2:
                return
            key = frozenset(c.id for c in bucket_clients)
            if key in group_map:
                group_map[key][1].add(reason_code)
            else:
                group_map[key] = (list(bucket_clients), {reason_code})
            for i in range(len(bucket_clients)):
                for j in range(i + 1, len(bucket_clients)):
                    a, b = bucket_clients[i].id, bucket_clients[j].id
                    exact_pair_keys.add((min(a, b), max(a, b)))

        for nn, grp in by_name.items():
            if len(grp) > 1:
                register_exact_bucket(grp, "same_name")

        for nc, grp in by_cui.items():
            if 2 <= len(grp) <= 5:
                register_exact_bucket(grp, "same_cui")

        for np, grp in by_phone.items():
            if 2 <= len(grp) <= 5:
                # Skip if any member uses an internal admin email and group has >2 distinct names
                distinct_names = {norm_names[c.id] for c in grp if norm_names[c.id]}
                has_internal = any(normalize_email(c.email) in internal_emails for c in grp)
                if has_internal and len(distinct_names) > 2:
                    continue
                register_exact_bucket(grp, "same_phone")

        for ne, grp in by_email.items():
            if ne in internal_emails:
                continue
            if 2 <= len(grp) <= 5:
                register_exact_bucket(grp, "same_email")

        # Merge exact buckets ONLY when one is a subset of another (avoid duplicate cards)
        sorted_buckets = sorted(group_map.items(), key=lambda item: -len(item[0]))
        kept_exact: List[Tuple[frozenset, List[Client], Set[str]]] = []
        for id_set, (grp_clients, reasons) in sorted_buckets:
            merged_into_existing = False
            for idx, (ex_set, ex_clients, ex_reasons) in enumerate(kept_exact):
                if id_set.issubset(ex_set):
                    ex_reasons.update(reasons)
                    merged_into_existing = True
                    break
            if not merged_into_existing:
                kept_exact.append((id_set, grp_clients, set(reasons)))

        for id_set, grp_clients, reasons in kept_exact:
            if id_set in seen_exact_sets:
                continue
            seen_exact_sets.add(id_set)
            suggested_id = _suggest_primary_id(grp_clients, stats)
            # Order primary first, then by work_orders desc
            grp_sorted = sorted(
                grp_clients,
                key=lambda c: (0 if c.id == suggested_id else 1, -stats[c.id]["work_orders_count"], (c.name or "").lower()),
            )
            exact_groups_out.append({
                "group_id": f"exact_{suggested_id}_{len(grp_sorted)}",
                "match_type": "exact",
                "reasons": sorted(reasons),
                "suggested_primary_id": suggested_id,
                "clients": [_serialize_candidate(c, stats) for c in grp_sorted],
            })

        # 3) Similar / fuzzy groups (typos, accents, prefix + city/surname like VITALIK vs Vitalik,Zellik)
        # Work on one representative per unique normalized name so exact duplicates don't spam similar pairs
        rep_by_norm: Dict[str, Client] = {}
        for c in org_clients:
            nn = norm_names[c.id]
            if len(nn) < 4:
                continue
            if nn not in rep_by_norm or stats[c.id]["work_orders_count"] > stats[rep_by_norm[nn].id]["work_orders_count"]:
                rep_by_norm[nn] = c

        reps = list(rep_by_norm.items())
        for i in range(len(reps)):
            ni, ci = reps[i]
            for j in range(i + 1, len(reps)):
                nj, cj = reps[j]
                pair = (min(ci.id, cj.id), max(ci.id, cj.id))
                if pair in exact_pair_keys:
                    continue

                reason_tag = None
                # Case A: high Levenshtein / SequenceMatcher similarity (typos / accents)
                if abs(len(ni) - len(nj)) <= max(len(ni), len(nj)) * 0.4:
                    ratio = SequenceMatcher(None, ni, nj).ratio()
                    if ratio >= 0.84:
                        reason_tag = f"similar_name:{int(round(ratio * 100))}"

                # Case B: whole-word prefix containment (e.g. "vitalik" in "vitalik zellik", "jora" in "jora buleziuk")
                if not reason_tag:
                    shorter, longer = (ni, nj) if len(ni) < len(nj) else (nj, ni)
                    if len(shorter) >= 4 and (longer.startswith(shorter + " ") or longer.endswith(" " + shorter)):
                        # Ignore ultra-generic words
                        if shorter not in {"client", "chape", "devis", "test", "groupe", "group", "company", "build", "maison", "construction"}:
                            reason_tag = "name_prefix"

                if reason_tag:
                    # Include all exact-name siblings of both representatives
                    members = list({c.id: c for c in (by_name[ni] + by_name[nj])}.values())
                    mset = frozenset(c.id for c in members)
                    if mset in seen_exact_sets or mset in seen_similar_sets:
                        continue
                    seen_similar_sets.add(mset)
                    suggested_id = _suggest_primary_id(members, stats)
                    members_sorted = sorted(
                        members,
                        key=lambda c: (0 if c.id == suggested_id else 1, -stats[c.id]["work_orders_count"], (c.name or "").lower()),
                    )
                    similar_groups_out.append({
                        "group_id": f"sim_{suggested_id}_{len(members_sorted)}",
                        "match_type": "similar",
                        "reasons": [reason_tag],
                        "suggested_primary_id": suggested_id,
                        "clients": [_serialize_candidate(c, stats) for c in members_sorted],
                    })

    # Sort exact groups: clients with most work orders / pricing first
    exact_groups_out.sort(
        key=lambda g: (
            -sum(c["work_orders_count"] for c in g["clients"]),
            -len(g["clients"]),
            (g["clients"][0]["name"] or "").lower(),
        )
    )
    similar_groups_out.sort(
        key=lambda g: (
            -sum(c["work_orders_count"] for c in g["clients"]),
            (g["clients"][0]["name"] or "").lower(),
        )
    )

    return {
        "exact_groups": exact_groups_out,
        "similar_groups": similar_groups_out,
        "total_exact_groups": len(exact_groups_out),
        "total_similar_groups": len(similar_groups_out),
    }


def find_similar_clients(
    db: Session,
    org_id: Optional[str],
    name: Optional[str] = None,
    phone: Optional[str] = None,
    email: Optional[str] = None,
    cui: Optional[str] = None,
    exclude_id: Optional[str] = None,
    limit: int = 5,
) -> List[dict]:
    """
    Fast read-only anti-duplicate check used when creating or editing a client.
    """
    nn = normalize_name(name)
    np = normalize_phone(phone)
    ne = normalize_email(email)
    nc = normalize_cui(cui)

    if not any([nn and len(nn) >= 3, np, ne, nc]):
        return []

    query = db.query(Client).filter(Client.is_active == True)
    if org_id:
        query = query.filter(Client.organization_id == org_id)
    if exclude_id:
        query = query.filter(Client.id != exclude_id)
    candidates = query.all()

    scored: List[Tuple[int, Client, str]] = []
    for c in candidates:
        c_cui = normalize_cui(c.cui)
        if nc and c_cui and nc == c_cui:
            scored.append((100, c, "same_cui"))
            continue

        c_phone = normalize_phone(c.phone)
        if np and c_phone and np == c_phone:
            scored.append((98, c, "same_phone"))
            continue

        c_email = normalize_email(c.email)
        if ne and c_email and ne == c_email:
            scored.append((96, c, "same_email"))
            continue

        if nn and len(nn) >= 3:
            c_name = normalize_name(c.name)
            if not c_name:
                continue
            if c_name == nn:
                scored.append((95, c, "same_name"))
                continue
            if len(nn) >= 4 and len(c_name) >= 4:
                ratio = SequenceMatcher(None, nn, c_name).ratio()
                if ratio >= 0.80:
                    scored.append((int(ratio * 90), c, f"similar_name:{int(round(ratio * 100))}"))
                    continue
                shorter, longer = (nn, c_name) if len(nn) < len(c_name) else (c_name, nn)
                if len(shorter) >= 4 and (longer.startswith(shorter + " ") or longer.endswith(" " + shorter)):
                    scored.append((74, c, "name_prefix"))

    if not scored:
        return []

    scored.sort(key=lambda item: (-item[0], (item[1].name or "").lower()))
    top = scored[:limit]
    stats = _get_client_stats(db, [c.id for _, c, _ in top])

    results = []
    for score, c, reason in top:
        entry = _serialize_candidate(c, stats)
        entry["match_reason"] = reason
        entry["match_score"] = score
        results.append(entry)
    return results


def merge_clients_atomic(
    db: Session,
    org_id: Optional[str],
    primary_id: str,
    duplicate_ids: List[str],
) -> dict:
    """
    Atomically merge duplicate_ids into primary_id inside ONE DB transaction.

    Safety invariants:
      1. Primary and all duplicates must belong to the EXACT SAME organization_id.
      2. If BOTH primary and a duplicate have custom PricingSetting rows, abort with 409
         so preferential pricing is NEVER silently deleted by CASCADE.
      3. Reassigns WorkOrder, ConstructionSite, Admin, and PricingSetting to primary_id.
      4. Already-invoiced WorkOrders keep their historical client_name untouched (legal snapshot).
      5. Never modifies WorkOrder.prices, proforma_data, invoice_number, or photos.
      6. Copies missing contact/fiscal fields from duplicates onto primary.
      7. Verifies 0 remaining FK references before deleting duplicate Client rows.
    """
    clean_dup_ids = list(dict.fromkeys([d for d in duplicate_ids if d and d != primary_id]))
    if not clean_dup_ids:
        raise HTTPException(
            status_code=400,
            detail="Sélectionnez au moins un doublon différent du client principal.",
        )

    primary_q = db.query(Client).filter(Client.id == primary_id)
    if org_id:
        primary_q = primary_q.filter(Client.organization_id == org_id)
    primary = primary_q.first()
    if not primary:
        raise HTTPException(status_code=404, detail="Client principal introuvable.")

    target_org_id = primary.organization_id

    duplicates = (
        db.query(Client)
        .filter(Client.id.in_(clean_dup_ids), Client.organization_id == target_org_id)
        .all()
    )
    if len(duplicates) != len(clean_dup_ids):
        raise HTTPException(
            status_code=400,
            detail="Un ou plusieurs doublons sont introuvables ou appartiennent à une autre organisation.",
        )

    # Check PricingSetting conflict (CASCADE FK protection)
    primary_pricing = (
        db.query(PricingSetting)
        .filter(PricingSetting.client_id == primary.id)
        .first()
    )
    dup_pricings = (
        db.query(PricingSetting)
        .filter(PricingSetting.client_id.in_(clean_dup_ids))
        .all()
    )
    if primary_pricing and dup_pricings:
        raise HTTPException(
            status_code=409,
            detail="Conflit de tarifs préférentiels : le client principal et au moins un doublon ont tous les deux des tarifs personnalisés. Veuillez vérifier les tarifs avant de fusionner.",
        )
    if len(dup_pricings) > 1:
        raise HTTPException(
            status_code=409,
            detail="Plusieurs doublons possèdent des tarifs personnalisés distincts. Fusionnez-les un par un après vérification.",
        )

    try:
        # 1. Copy missing fields from duplicates (ordered by completeness desc)
        duplicates_ordered = sorted(duplicates, key=lambda d: -_completeness_score(d))
        fillable_fields = (
            "cui",
            "reg_com",
            "address",
            "contact_person",
            "phone",
            "email",
            "bank_name",
            "iban",
            "swift",
        )
        for field in fillable_fields:
            if not getattr(primary, field, None):
                for dup in duplicates_ordered:
                    val = getattr(dup, field, None)
                    if val:
                        setattr(primary, field, val)
                        break

        if primary.latitude is None or primary.longitude is None:
            for dup in duplicates_ordered:
                if dup.latitude is not None and dup.longitude is not None:
                    primary.latitude = dup.latitude
                    primary.longitude = dup.longitude
                    break

        if not primary.is_favorite and any(d.is_favorite for d in duplicates):
            primary.is_favorite = True

        # Preserve audit trail in internal_notes
        merged_names = [d.name for d in duplicates if d.name]
        extra_notes = [d.internal_notes.strip() for d in duplicates if (d.internal_notes or "").strip()]
        stamp = datetime.utcnow().strftime("%d/%m/%Y")
        audit_line = f"[Fusion {stamp}] Fusionné depuis: {', '.join(merged_names)}"
        notes_parts = [p for p in [(primary.internal_notes or "").strip(), audit_line, *extra_notes] if p]
        primary.internal_notes = "\n".join(notes_parts)
        primary.updated_at = datetime.utcnow()

        # 2. Reassign WorkOrders (preserve legal client_name on already-invoiced orders)
        moved_non_invoiced = (
            db.query(WorkOrder)
            .filter(
                WorkOrder.client_id.in_(clean_dup_ids),
                WorkOrder.organization_id == target_org_id,
                (WorkOrder.is_invoiced == False) | (WorkOrder.is_invoiced == None),
            )
            .update(
                {"client_id": primary.id, "client_name": primary.name},
                synchronize_session=False,
            )
        )
        moved_invoiced = (
            db.query(WorkOrder)
            .filter(
                WorkOrder.client_id.in_(clean_dup_ids),
                WorkOrder.organization_id == target_org_id,
                WorkOrder.is_invoiced == True,
            )
            .update(
                {"client_id": primary.id},
                synchronize_session=False,
            )
        )
        moved_work_orders = int(moved_non_invoiced or 0) + int(moved_invoiced or 0)

        # 3. Reassign ConstructionSites
        moved_sites = (
            db.query(ConstructionSite)
            .filter(ConstructionSite.client_id.in_(clean_dup_ids))
            .update({"client_id": primary.id}, synchronize_session=False)
        )

        # 4. Reassign Partner Admins
        moved_admins = (
            db.query(Admin)
            .filter(Admin.client_id.in_(clean_dup_ids))
            .update({"client_id": primary.id}, synchronize_session=False)
        )

        # 5. Reassign PricingSetting if duplicate had one and primary did not
        moved_pricing = 0
        if not primary_pricing and dup_pricings:
            moved_pricing = (
                db.query(PricingSetting)
                .filter(PricingSetting.client_id.in_(clean_dup_ids))
                .update({"client_id": primary.id}, synchronize_session=False)
            )

        db.flush()

        # 6. Safety assertion: ZERO remaining references before deleting duplicate Client rows
        rem_wo = db.query(WorkOrder).filter(WorkOrder.client_id.in_(clean_dup_ids)).count()
        rem_sites = db.query(ConstructionSite).filter(ConstructionSite.client_id.in_(clean_dup_ids)).count()
        rem_admins = db.query(Admin).filter(Admin.client_id.in_(clean_dup_ids)).count()
        rem_pricing = db.query(PricingSetting).filter(PricingSetting.client_id.in_(clean_dup_ids)).count()
        if rem_wo or rem_sites or rem_admins or rem_pricing:
            raise RuntimeError(
                f"Residual references detected before delete: wo={rem_wo}, sites={rem_sites}, admins={rem_admins}, pricing={rem_pricing}"
            )

        for dup in duplicates:
            db.delete(dup)

        db.commit()
        db.refresh(primary)

        return {
            "primary_id": primary.id,
            "primary_name": primary.name,
            "merged_count": len(duplicates),
            "merged_names": merged_names,
            "moved_work_orders": moved_work_orders,
            "moved_sites": int(moved_sites or 0),
            "moved_admins": int(moved_admins or 0),
            "moved_pricing": int(moved_pricing or 0),
        }
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Erreur lors de la fusion des clients : {str(e)}")
