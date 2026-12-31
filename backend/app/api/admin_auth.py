from fastapi import APIRouter, Depends, HTTPException, status, Request, UploadFile, File
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from sqlalchemy import text as sqlt
from sqlalchemy.orm import Session
from pydantic import BaseModel, EmailStr
from datetime import datetime, timedelta
from jose import JWTError, jwt
import hashlib
import io
import os
import uuid

from app.database import get_db
from app.models import Admin, User, Organization
from app.config import settings
from app.services.audit_service import log_audit

router = APIRouter()

# JWT Settings
SECRET_KEY = settings.JWT_SECRET_KEY
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24  # 24 hours

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/admin/login")


# Pydantic Models
class AdminLogin(BaseModel):
    email: EmailStr
    password: str
    accepted_terms: bool = False
    accepted_dpa: bool = False


from typing import Optional

class AdminResponse(BaseModel):
    id: str
    email: str
    full_name: str
    role: str
    is_active: bool
    is_super_admin: bool = False
    avatar_path: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


class Token(BaseModel):
    access_token: str
    token_type: str
    admin: AdminResponse
    worker_token: Optional[str] = None
    worker_data: Optional[dict] = None


def hash_password(password: str) -> str:
    """Hash password using bcrypt"""
    import bcrypt
    return bcrypt.hashpw(password.encode('utf-8'), bcrypt.gensalt()).decode('utf-8')


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify password against hash. Supports both bcrypt and legacy SHA256"""
    # Legacy SHA256 hashes are 64 characters long and don't start with $
    if len(hashed_password) == 64 and not hashed_password.startswith("$"):
        return hashlib.sha256(plain_password.encode()).hexdigest() == hashed_password
    
    # Otherwise use standard bcrypt verification
    try:
        import bcrypt
        return bcrypt.checkpw(plain_password.encode('utf-8'), hashed_password.encode('utf-8'))
    except Exception:
        return False


def create_access_token(data: dict, expires_delta: timedelta = None):
    """Create JWT access token"""
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.utcnow() + expires_delta
    else:
        expire = datetime.utcnow() + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt


_tenant_slug_to_id_cache: dict = {}

def get_current_admin(request: Request, token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    """Get current authenticated admin from JWT token"""
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        admin_id: str = payload.get("sub")
        token_role: str = str(payload.get("role") or "").upper()
        if admin_id is None or token_role == "PARTNER":
            raise credentials_exception
        if payload.get("type") == "refresh":
            raise credentials_exception
    except JWTError:
        raise credentials_exception
    
    admin = db.query(Admin).filter(Admin.id == admin_id).first()
    if admin is None:
        raise credentials_exception
    if str(getattr(admin, "role", "") or "").upper() == "PARTNER":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Partner accounts cannot access administrator endpoints",
        )
    
    if not admin.is_active:
        raise HTTPException(status_code=400, detail="Inactive admin account")
    
    # If super admin, infer organization_id from subdomain to scope data to the current tenant
    if admin.role == 'SUPER_ADMIN' or admin.is_super_admin:
        # Auto-heal data corruption (in case a previous bug saved their org_id)
        if admin.organization_id is not None:
            admin.organization_id = None
            db.commit()
            
        # Detach the admin instance from the session to prevent any in-memory 
        # modifications (like impersonation or IP tracking) from being saved to the database!
        db.expunge(admin)
        
        # First, try to get the explicit tenant subdomain sent by frontend (bypasses Vite proxy issues)
        subdomain = request.headers.get("x-tenant-subdomain")
        
        if not subdomain:
            # Fallback to Host header
            host = request.headers.get("x-forwarded-host", request.headers.get("host", ""))
            if host:
                subdomain = host.split(".")[0]
                if ":" in subdomain:
                    subdomain = subdomain.split(":")[0]
                
        # Avoid looking up master domain or local if they don't map to a tenant
        if subdomain and subdomain not in ["localhost", "127", "pontaj", "www", "app", "admin", "master"]:
            import time as _time
            now_ts = _time.time()
            cached_org = _tenant_slug_to_id_cache.get(subdomain)
            if cached_org and (now_ts - cached_org[0]) < 60.0:
                admin.organization_id = cached_org[1]
            else:
                tenant = db.query(Organization).filter(Organization.slug == subdomain).first()
                if tenant:
                    _tenant_slug_to_id_cache[subdomain] = (now_ts, tenant.id)
                    admin.organization_id = tenant.id
                
    # Store IP for audit logs - check proxy headers first (Netlify, Cloudflare, etc.)
    ip = request.headers.get("cf-connecting-ip") or \
         request.headers.get("x-forwarded-for") or \
         request.headers.get("x-nf-client-connection-ip") or \
         request.headers.get("true-client-ip") or \
         request.headers.get("x-real-ip")
         
    if not ip and getattr(request, 'client', None):
        ip = request.client.host
        
    if ip and "," in ip:
        ip = ip.split(",")[0].strip()
        
    admin.current_ip = ip
    
    return admin


def get_current_admin_or_user(request: Request, token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    """Accept either an authenticated Admin JWT or an authenticated Employee User JWT."""
    try:
        return get_current_admin(request=request, token=token, db=db)
    except HTTPException:
        pass

    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id: str = payload.get("sub")
        if not user_id:
            raise credentials_exception
    except JWTError:
        raise credentials_exception

    user = db.query(User).filter(User.id == user_id, User.is_active == True).first()
    if not user:
        raise credentials_exception
    return user


# Routes
@router.post("/login", response_model=Token)
def admin_login(request: Request, credentials: AdminLogin, db: Session = Depends(get_db)):
    """Admin login with email and password"""
    from sqlalchemy import func
    from app.services.rate_limiter import get_client_ip, check_rate_limit, record_rate_limit_hit, reset_rate_limit
    email_clean = credentials.email.lower().strip()
    client_ip = get_client_ip(request)
    rl_key = f"{client_ip}:{email_clean}"

    # Anti-brute-force: max 10 failed attempts / 15 min per IP+email, and 30 / 15 min per IP
    check_rate_limit("admin_login", rl_key, limit=10, window_seconds=900, detail="Prea multe încercări eșuate. Încearcă din nou peste 15 minute.", record=False)
    check_rate_limit("admin_login_ip", client_ip, limit=30, window_seconds=900, detail="Prea multe încercări de autentificare. Încearcă din nou peste 15 minute.", record=False)
    
    # Prioritize super admin if multiple accounts exist with the same email, and NEVER allow PARTNER accounts into admin login
    admin = db.query(Admin).filter(
        func.lower(Admin.email) == email_clean,
        Admin.role != "PARTNER"
    ).order_by(
        Admin.is_super_admin.desc(), 
        Admin.role.desc()
    ).first()
    
    if not admin or not verify_password(credentials.password, admin.password_hash):
        record_rate_limit_hit("admin_login", rl_key, 900)
        record_rate_limit_hit("admin_login_ip", client_ip, 900)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )
    
    if not admin.is_active:
        raise HTTPException(status_code=400, detail="Inactive admin account")

    reset_rate_limit("admin_login", rl_key)
    
    # Transparently upgrade legacy SHA-256 password hash to bcrypt on successful login
    modified = False
    if admin.password_hash and len(admin.password_hash) == 64 and not admin.password_hash.startswith("$"):
        admin.password_hash = hash_password(credentials.password)
        modified = True
    # Save terms and DPA acceptance timestamps if not previously saved
    if credentials.accepted_terms and not admin.accepted_terms_at:
        admin.accepted_terms_at = datetime.utcnow()
        modified = True
    if credentials.accepted_dpa and not admin.accepted_dpa_at:
        admin.accepted_dpa_at = datetime.utcnow()
        modified = True
        
    if modified:
        db.commit()
    
    # Create access token with super admin flag
    access_token_expires = timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    access_token = create_access_token(
        data={"sub": admin.id, "email": admin.email, "role": admin.role, "is_super_admin": bool(admin.is_super_admin)},
        expires_delta=access_token_expires
    )
    
    # Look up matching User record to get avatar_path and potentially issue a worker token
    user_record = db.query(User).filter(User.email == admin.email).first()
    avatar_path = _resolve_admin_avatar(db, admin, user_record)

    worker_token = None
    worker_data = None
    if user_record:
        from app.auth import create_access_token as create_worker_token
        worker_token = create_worker_token(
            data={"sub": user_record.id, "email": user_record.email, "role": "driver"}
        )
        worker_data = {
            "id": user_record.id,
            "email": user_record.email,
            "full_name": user_record.full_name,
            "role": "driver",
            "organization_id": getattr(user_record, 'organization_id', None)
        }

    # Determine organization_id for logging
    log_org_id = admin.organization_id
    if not log_org_id and (admin.role == 'SUPER_ADMIN' or getattr(admin, 'is_super_admin', False)):
        subdomain = request.headers.get("x-tenant-subdomain")
        if not subdomain:
            host = request.headers.get("x-forwarded-host", request.headers.get("host", ""))
            if host:
                subdomain = host.split(".")[0]
                if ":" in subdomain:
                    subdomain = subdomain.split(":")[0]
        if subdomain and subdomain not in ["localhost", "127", "pontaj"]:
            tenant = db.query(Organization).filter(Organization.slug == subdomain).first()
            if tenant:
                log_org_id = tenant.id

    # Log admin login
    if log_org_id:
        ip = request.headers.get("cf-connecting-ip") or \
             request.headers.get("x-forwarded-for") or \
             request.headers.get("x-nf-client-connection-ip") or \
             request.headers.get("true-client-ip") or \
             request.headers.get("x-real-ip")
             
        if not ip and getattr(request, 'client', None):
            ip = request.client.host
            
        if ip and "," in ip:
            ip = ip.split(",")[0].strip()
            
        log_audit(
            db=db,
            organization_id=log_org_id,
            admin_id=admin.id,
            action="LOGIN_ADMIN",
            details={"message": "Administrator logged in successfully", "email": admin.email},
            ip_address=ip
        )

    return {
        "access_token": access_token,
        "token_type": "bearer",
        "admin": {
            "id": admin.id,
            "email": admin.email,
            "full_name": admin.full_name,
            "role": admin.role,
            "is_active": admin.is_active,
            "is_super_admin": bool(admin.is_super_admin),
            "avatar_path": avatar_path,
            "created_at": admin.created_at,
        },
        "worker_token": worker_token,
        "worker_data": worker_data
    }


def _resolve_admin_avatar(db: Session, admin: Admin, user_record: Optional[User] = None) -> Optional[str]:
    """Resolves admin profile photo from `saas_app.admin_ui_preferences.avatar_url`, falling back to matching `User.avatar_path`."""
    try:
        row = db.execute(
            sqlt("SELECT avatar_url FROM saas_app.admin_ui_preferences WHERE admin_id = :aid"),
            {"aid": str(admin.id)},
        ).fetchone()
        if row and getattr(row, "avatar_url", None) and str(row.avatar_url).strip():
            return str(row.avatar_url).strip()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
    if user_record is None:
        user_record = db.query(User).filter(User.email == admin.email).first()
    return getattr(user_record, "avatar_path", None) if user_record else None


@router.get("/me", response_model=AdminResponse)
def get_admin_profile(current_admin: Admin = Depends(get_current_admin), db: Session = Depends(get_db)):
    """Get current admin profile"""
    avatar_path = _resolve_admin_avatar(db, current_admin)
    return {
        "id": current_admin.id,
        "email": current_admin.email,
        "full_name": current_admin.full_name,
        "role": current_admin.role,
        "is_active": current_admin.is_active,
        "is_super_admin": bool(current_admin.is_super_admin),
        "avatar_path": avatar_path,
        "created_at": current_admin.created_at,
    }


@router.post("/me/avatar")
async def upload_admin_avatar(
    file: UploadFile = File(...),
    current_admin: Admin = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    """Upload a crisp square profile photo for the currently logged-in admin (saved across Mac/iPhone/iPad)."""
    from app.storage import upload_file
    from app.api.admin_assistant import _ensure_assistant_chat_tables

    raw = await file.read()
    if not raw or len(raw) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Image too large or empty (max 10 MB)")

    out_bytes = raw
    content_type = (file.content_type or "image/jpeg").lower()
    ext = "jpg"
    try:
        from PIL import Image, ImageOps
        img = Image.open(io.BytesIO(raw))
        img = ImageOps.exif_transpose(img)
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
        elif img.mode == "L":
            img = img.convert("RGB")
        w, h = img.size
        side = min(w, h)
        left = (w - side) // 2
        top = (h - side) // 2
        img = img.crop((left, top, left + side, top + side))
        img.thumbnail((512, 512))
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=88, optimize=True)
        out_bytes = buf.getvalue()
        content_type = "image/jpeg"
        ext = "jpg"
    except Exception:
        if "png" in content_type:
            ext = "png"
        elif "webp" in content_type:
            ext = "webp"

    fname = f"avatars/admin_{str(current_admin.id)[:8]}_{uuid.uuid4().hex[:8]}.{ext}"
    avatar_url = upload_file(out_bytes, fname, content_type)
    if not avatar_url:
        raise HTTPException(status_code=500, detail="Failed to upload avatar")

    _ensure_assistant_chat_tables(db)
    org_id = str(getattr(current_admin, "organization_id", "") or "global")
    db.execute(
        sqlt("""
            INSERT INTO saas_app.admin_ui_preferences (admin_id, organization_id, avatar_url, updated_at)
            VALUES (:aid, :oid, :url, NOW())
            ON CONFLICT (admin_id) DO UPDATE SET
                avatar_url = EXCLUDED.avatar_url,
                updated_at = NOW()
        """),
        {"aid": str(current_admin.id), "oid": org_id, "url": avatar_url},
    )
    user_record = db.query(User).filter(User.email == current_admin.email).first()
    if user_record:
        user_record.avatar_path = avatar_url
    db.commit()
    return {"avatar_path": avatar_url}


@router.post("/refresh", response_model=Token)
def refresh_token(current_admin: Admin = Depends(get_current_admin)):
    """Refresh access token"""
    access_token_expires = timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    access_token = create_access_token(
        data={"sub": current_admin.id, "email": current_admin.email, "role": current_admin.role, "is_super_admin": bool(current_admin.is_super_admin)},
        expires_delta=access_token_expires
    )
    
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "admin": current_admin
    }

@router.get("/me/calendar-token")
def get_calendar_token(current_admin: Admin = Depends(get_current_admin), db: Session = Depends(get_db)):
    """Get the organization's calendar token"""
    import uuid
    from app.models import Organization
    org = db.query(Organization).filter(Organization.id == current_admin.organization_id).first()
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")
    
    if not org.calendar_token:
        org.calendar_token = str(uuid.uuid4())
        db.commit()
        db.refresh(org)
    
    return {"calendar_token": org.calendar_token, "organization_id": org.id}
