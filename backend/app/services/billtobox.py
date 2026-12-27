"""
Backwards-compatible Billtobox / Peppol wrapper.
Delegates all XML generation & dispatch to the unified Peppol BIS 3.0 engine
in `app.services.peppol_service` (Single Source of Truth).
"""

from app.services.peppol_service import (
    DEFAULT_SUPPLIER_CONFIG,
    _dispatch_billtobox_email,
    dispatch_peppol_invoice,
    generate_peppol_bis3_xml,
    read_org_peppol_config,
)


def generate_efff_xml(work_order, client, supplier_cfg=None, db=None):
    """
    Generate a strict Peppol BIS Billing 3.0 / e-FFF (UBL 2.1 Belgium) XML string.
    """
    cfg = supplier_cfg
    if cfg is None and db is not None and getattr(work_order, "organization_id", None):
        cfg = read_org_peppol_config(db, str(work_order.organization_id), mask_secrets=False)
    return generate_peppol_bis3_xml(work_order, client, supplier_cfg=cfg or DEFAULT_SUPPLIER_CONFIG, embed_pdf=False)


def send_invoice_to_billtobox(work_order, client, db=None):
    """
    Send the invoice through the tenant's configured Peppol Access Point
    (defaults to Billtobox Email UBL 2.1 when no API provider is configured).
    """
    if db is not None:
        ok, msg, _ext_id, _provider = dispatch_peppol_invoice(db, work_order, client)
        return ok, msg

    xml_str = generate_peppol_bis3_xml(work_order, client, supplier_cfg=DEFAULT_SUPPLIER_CONFIG, embed_pdf=True)
    ok, msg, _ext_id = _dispatch_billtobox_email(work_order, client, xml_str, DEFAULT_SUPPLIER_CONFIG)
    return ok, msg
