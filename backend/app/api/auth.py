from fastapi import APIRouter, Depends, HTTPException, status, Request
from sqlalchemy.orm import Session
from pydantic import BaseModel
from app.database import get_db
from app.models import User, Role, Organization
from app.auth import verify_pin, create_access_token, create_refresh_token
# Re-export get_current_user so all API files can import from app.api.auth
from app.auth import get_current_user  # noqa: F401

router = APIRouter()

class LoginRequest(BaseModel):
    employee_code: str
    pin: str
    accepted_terms: bool = False

class LoginResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "Bearer"
    expires_in: int
    user: dict

@router.post("/login", response_model=LoginResponse)
async def login(request: LoginRequest, http_request: Request, db: Session = Depends(get_db)):
    """Employee login with code + PIN (4-digit PIN kept practical for field workers, protected by brute-force rate limiting)"""
    from app.services.rate_limiter import get_client_ip, check_rate_limit, record_rate_limit_hit, reset_rate_limit

    emp_code = request.employee_code.strip()
    client_ip = get_client_ip(http_request)
    rl_key = f"{client_ip}:{emp_code.lower()}"
    check_rate_limit("worker_login", rl_key, limit=15, window_seconds=900, detail="Prea multe încercări greșite. Încearcă din nou peste 15 minute.", record=False)
    check_rate_limit("worker_login_ip", client_ip, limit=40, window_seconds=900, detail="Prea multe încercări de autentificare. Încearcă din nou peste 15 minute.", record=False)

    # Prefer tenant-scoped lookup when accessed on a tenant subdomain, falling back safely if not matched
    user = None
    subdomain = http_request.headers.get("x-tenant-subdomain")
    if not subdomain:
        host = http_request.headers.get("x-forwarded-host", http_request.headers.get("host", ""))
        if host:
            subdomain = host.split(".")[0].split(":")[0]
    if subdomain and subdomain not in ("localhost", "127", "pontaj", "www", "app", "admin", "master"):
        tenant = db.query(Organization).filter(Organization.slug == subdomain).first()
        if tenant:
            user = db.query(User).filter(
                User.employee_code == emp_code,
                User.organization_id == tenant.id
            ).first()
    if not user:
        user = db.query(User).filter(User.employee_code == emp_code).first()
    
    if not user or not user.is_active:
        record_rate_limit_hit("worker_login", rl_key, 900)
        record_rate_limit_hit("worker_login_ip", client_ip, 900)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials"
        )
    
    # Verify PIN
    if not verify_pin(request.pin, user.pin_hash):
        record_rate_limit_hit("worker_login", rl_key, 900)
        record_rate_limit_hit("worker_login_ip", client_ip, 900)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials"
        )

    reset_rate_limit("worker_login", rl_key)
    
    # Save terms acceptance timestamp if not previously saved
    if request.accepted_terms and not user.accepted_terms_at:
        from datetime import datetime
        user.accepted_terms_at = datetime.utcnow()
        db.commit()
    
    # Get role
    role = db.query(Role).filter(Role.id == user.role_id).first()
    
    # Create tokens
    token_data = {
        "sub": str(user.id),
        "org_id": str(user.organization_id),
        "role_code": role.code,
        "is_employee": role.is_employee
    }
    
    access_token = create_access_token(token_data)
    refresh_token = create_refresh_token({"sub": str(user.id)})
    
    return LoginResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        expires_in=900,  # 15 minutes
        user={
            "id": str(user.id),
            "full_name": user.full_name,
            "employee_code": user.employee_code,
            "avatar_path": user.avatar_path,
            "role": {
                "id": str(role.id),
                "code": role.code,
                "name": role.name,
                "is_employee": role.is_employee
            },
            "organization_id": str(user.organization_id)
        }
    )

@router.post("/logout")
async def logout():
    """Logout (client-side token removal)"""
    return {"message": "Logged out successfully"}

@router.get("/me")
async def get_me(current_user: User = Depends(get_current_user)):
    """Get current user info"""
    role = None
    if current_user.role_id:
        from app.database import get_db as _get_db
        db = next(_get_db())
        role = db.query(Role).filter(Role.id == current_user.role_id).first()
    
    return {
        "id": str(current_user.id),
        "full_name": current_user.full_name,
        "employee_code": current_user.employee_code,
        "avatar_path": current_user.avatar_path,
        "organization_id": str(current_user.organization_id),
        "role": {
            "code": role.code if role else None,
            "name": role.name if role else None,
            "is_employee": role.is_employee if role else True
        } if role else None
    }
