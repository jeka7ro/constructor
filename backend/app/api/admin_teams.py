"""
Admin API endpoints for team management
"""
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from typing import List, Optional
from pydantic import BaseModel, Field

from app.database import get_db
from app.models import Team, TeamMember, User, ConstructionSite, Role, Admin, Vehicle
from app.api.admin_auth import get_current_admin
from app.timezone import get_local_today

router = APIRouter(prefix="/admin/teams", tags=["admin-teams"])


class AdminTeamCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=255)
    team_leader_id: str
    site_id: Optional[str] = None
    color: Optional[str] = None
    robaws_email: Optional[str] = None
    robaws_password: Optional[str] = None
    whatsapp_group_id: Optional[str] = None
    default_vehicle_id: Optional[str] = None
    member_ids: List[str] = Field(default_factory=list)


class AdminTeamUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=255)
    team_leader_id: Optional[str] = None
    site_id: Optional[str] = None
    color: Optional[str] = None
    robaws_email: Optional[str] = None
    robaws_password: Optional[str] = None
    whatsapp_group_id: Optional[str] = None
    default_vehicle_id: Optional[str] = None
    is_active: Optional[bool] = None


def team_to_dict(team, db):
    """Convert a Team to a dict with leader & member details."""
    leader = db.query(User).filter(User.id == team.team_leader_id).first()
    site = db.query(ConstructionSite).filter(ConstructionSite.id == team.site_id).first() if team.site_id else None

    members_db = db.query(TeamMember).filter(TeamMember.team_id == team.id).all()
    members = []
    for tm in members_db:
        u = db.query(User).filter(User.id == tm.user_id).first()
        if u:
            role = db.query(Role).filter(Role.id == u.role_id).first()
            members.append({
                "user_id": u.id,
                "full_name": u.full_name,
                "employee_code": u.employee_code,
                "role_name": role.name if role else "N/A",
            })

    veh = db.query(Vehicle).filter(Vehicle.id == team.default_vehicle_id).first() if getattr(team, "default_vehicle_id", None) else None
    return {
        "id": team.id,
        "name": team.name,
        "team_leader_id": team.team_leader_id,
        "team_leader_name": leader.full_name if leader else "N/A",
        "site_id": team.site_id,
        "site_name": site.name if site else None,
        "is_active": team.is_active,
        "color": team.color,
        "robaws_email": team.robaws_email,
        "robaws_password": team.robaws_password,
        "whatsapp_group_id": getattr(team, "whatsapp_group_id", None),
        "default_vehicle_id": getattr(team, "default_vehicle_id", None),
        "vehicle_id": veh.id if veh else None,
        "vehicle_name": veh.name if veh else None,
        "plate_number": (veh.plate_number if veh and veh.plate_number != "NN" else None),
        "sand_capacity_tons": getattr(veh, "sand_capacity_tons", None) if veh else None,
        "daily_fixed_cost_eur": getattr(veh, "daily_fixed_cost_eur", None) if veh else None,
        "member_count": len(members) + (1 if leader else 0),
        "members": members,
        "created_at": team.created_at.isoformat() if team.created_at else None,
    }


@router.get("")
@router.get("/")
def list_teams(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """List all teams."""
    teams = db.query(Team).filter(Team.organization_id == current_admin.organization_id).order_by(Team.created_at.desc()).all()
    if not teams:
        return {"teams": []}
    
    leader_ids = [t.team_leader_id for t in teams if t.team_leader_id]
    leaders = {u.id: u for u in db.query(User).filter(User.id.in_(leader_ids)).all()}
    
    site_ids = [t.site_id for t in teams if t.site_id]
    sites = {s.id: s for s in db.query(ConstructionSite).filter(ConstructionSite.id.in_(site_ids)).all()}
    
    team_ids = [t.id for t in teams]
    members_db = db.query(TeamMember).filter(TeamMember.team_id.in_(team_ids)).all()
    
    user_ids = [tm.user_id for tm in members_db]
    users = {u.id: u for u in db.query(User).filter(User.id.in_(user_ids)).all()}
    
    roles = {r.id: r for r in db.query(Role).all()}
    
    team_members_map = {t.id: [] for t in teams}
    for tm in members_db:
        u = users.get(tm.user_id)
        if u:
            role = roles.get(u.role_id)
            team_members_map[tm.team_id].append({
                "user_id": u.id,
                "full_name": u.full_name,
                "employee_code": u.employee_code,
                "role_name": role.name if role else "N/A",
            })

    team_vehicle_map = {}
    try:
        from sqlalchemy import text as sqlt
        veh_rows = db.execute(sqlt("""
            SELECT t.id AS team_id, v.id AS vehicle_id, v.name AS vehicle_name, v.plate_number, v.sand_capacity_tons, v.daily_fixed_cost_eur
            FROM saas_app.teams t
            LEFT JOIN saas_app.team_members tm ON tm.team_id = t.id AND tm.is_active = true
            LEFT JOIN saas_app.vehicle_user_assignments vua
                   ON (vua.user_id = tm.user_id OR vua.user_id = t.team_leader_id) AND vua.is_active = true
            LEFT JOIN saas_app.vehicles v ON v.id = COALESCE(t.default_vehicle_id, vua.vehicle_id)
            WHERE v.id IS NOT NULL
        """)).fetchall()
        for vr in veh_rows:
            if vr.team_id not in team_vehicle_map:
                plate = vr.plate_number if vr.plate_number and vr.plate_number != 'NN' else None
                team_vehicle_map[vr.team_id] = {
                    "vehicle_id": str(vr.vehicle_id),
                    "vehicle_name": vr.vehicle_name,
                    "plate_number": plate,
                    "sand_capacity_tons": vr.sand_capacity_tons,
                    "daily_fixed_cost_eur": vr.daily_fixed_cost_eur,
                }
    except Exception as _ve:
        db.rollback()
        print(f"team_vehicle_map lookup skipped: {_ve}")
            
    result = []
    for team in teams:
        leader = leaders.get(team.team_leader_id)
        site = sites.get(team.site_id)
        members = team_members_map.get(team.id, [])
        veh_info = team_vehicle_map.get(team.id, {})
        
        result.append({
            "id": team.id,
            "name": team.name,
            "team_leader_id": team.team_leader_id,
            "team_leader_name": leader.full_name if leader else "N/A",
            "site_id": team.site_id,
            "site_name": site.name if site else None,
            "is_active": team.is_active,
            "color": team.color,
            "robaws_email": team.robaws_email,
            "robaws_password": team.robaws_password,
            "whatsapp_group_id": getattr(team, "whatsapp_group_id", None),
            "default_vehicle_id": getattr(team, "default_vehicle_id", None),
            "member_count": len(members) + (1 if leader else 0),
            "members": members,
            "vehicle_id": veh_info.get("vehicle_id"),
            "vehicle_name": veh_info.get("vehicle_name"),
            "plate_number": veh_info.get("plate_number"),
            "sand_capacity_tons": veh_info.get("sand_capacity_tons"),
            "daily_fixed_cost_eur": veh_info.get("daily_fixed_cost_eur"),
            "created_at": team.created_at.isoformat() if team.created_at else None,
        })
        
    return {"teams": result}


@router.get("/whatsapp-groups")
def list_ultramsg_whatsapp_groups(
    current_admin: Admin = Depends(get_current_admin),
):
    """Fetch WhatsApp groups where the connected UltraMsg number is a member."""
    import os
    import httpx

    inst = os.getenv("ULTRAMSG_INSTANCE_ID")
    tok = os.getenv("ULTRAMSG_API_TOKEN")
    if not inst or not tok:
        return {"groups": [], "connected": False}
    try:
        r = httpx.get(
            f"https://api.ultramsg.com/{inst}/groups",
            params={"token": tok},
            timeout=8.0,
        )
        if r.status_code != 200:
            return {"groups": [], "connected": False}
        raw = r.json()
        if not isinstance(raw, list):
            return {"groups": [], "connected": True}
        groups = []
        for g in raw:
            gid = str(g.get("id") or "").strip()
            gname = str(g.get("name") or gid).strip()
            if gid.endswith("@g.us"):
                groups.append({"id": gid, "name": gname})
        groups.sort(key=lambda x: x["name"].lower())
        return {"groups": groups, "connected": True}
    except Exception:
        return {"groups": [], "connected": False}


@router.post("/", status_code=status.HTTP_201_CREATED)
def create_team(
    data: AdminTeamCreate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Create a new team (admin)."""
    leader = db.query(User).filter(User.id == data.team_leader_id).first()
    if not leader:
        raise HTTPException(status_code=404, detail="Liderul nu a fost găsit")

    team = Team(
        name=data.name,
        team_leader_id=data.team_leader_id,
        organization_id=current_admin.organization_id,
        site_id=data.site_id,
        color=data.color,
        robaws_email=data.robaws_email,
        robaws_password=data.robaws_password,
        whatsapp_group_id=(data.whatsapp_group_id.strip() if data.whatsapp_group_id else None),
        default_vehicle_id=(data.default_vehicle_id or None),
        is_active=True,
    )
    db.add(team)
    db.flush()

    # Add members
    for uid in data.member_ids:
        db.add(TeamMember(team_id=team.id, user_id=uid, joined_date=get_local_today()))

    db.commit()
    db.refresh(team)
    return team_to_dict(team, db)


@router.put("/{team_id}")
def update_team(
    team_id: str,
    data: AdminTeamUpdate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Update a team."""
    team = db.query(Team).filter(Team.id == team_id).first()
    if not team:
        raise HTTPException(status_code=404, detail="Echipa nu a fost găsită")

    if data.name is not None:
        team.name = data.name
    if data.team_leader_id is not None:
        team.team_leader_id = data.team_leader_id
    if data.site_id is not None:
        team.site_id = data.site_id
    if data.color is not None:
        team.color = data.color
    if data.robaws_email is not None:
        team.robaws_email = data.robaws_email
    if data.robaws_password is not None:
        team.robaws_password = data.robaws_password
    if "whatsapp_group_id" in data.model_fields_set:
        team.whatsapp_group_id = data.whatsapp_group_id.strip() if data.whatsapp_group_id else None
    if "default_vehicle_id" in data.model_fields_set:
        team.default_vehicle_id = data.default_vehicle_id or None
    if data.is_active is not None:
        team.is_active = data.is_active

    db.commit()
    db.refresh(team)
    return team_to_dict(team, db)


@router.put("/{team_id}/members")
def set_team_members(
    team_id: str,
    member_ids: List[str],
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Set the list of members for a team (replaces existing)."""
    team = db.query(Team).filter(Team.id == team_id).first()
    if not team:
        raise HTTPException(status_code=404, detail="Echipa nu a fost găsită")

    # Remove old members
    db.query(TeamMember).filter(TeamMember.team_id == team_id).delete()

    # Add new ones
    for uid in member_ids:
        db.add(TeamMember(team_id=team_id, user_id=uid, joined_date=get_local_today()))

    db.commit()
    return team_to_dict(team, db)


@router.delete("/{team_id}")
def delete_team(
    team_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Delete a team."""
    team = db.query(Team).filter(Team.id == team_id).first()
    if not team:
        raise HTTPException(status_code=404, detail="Echipa nu a fost găsită")

    db.query(TeamMember).filter(TeamMember.team_id == team_id).delete()
    db.delete(team)
    db.commit()
    return {"message": "Echipă ștearsă"}


@router.get("/available-users")
def get_available_users(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Get all users that can be team leaders or members."""
    users_roles = db.query(User, Role).join(Role, User.role_id == Role.id).filter(
        User.is_active == True,
        User.organization_id == current_admin.organization_id,
        ~Role.name.ilike('%admin%'),
        ~Role.code.ilike('%admin%'),
        ~Role.name.ilike('%master%')
    ).all()
    result = []
    for u, role in users_roles:
        result.append({
            "id": u.id,
            "full_name": u.full_name,
            "employee_code": u.employee_code,
            "role_name": role.name if role else "N/A",
            "role_code": role.code if role else None,
        })
    return {"users": result}
