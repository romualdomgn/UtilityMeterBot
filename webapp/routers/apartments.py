"""Profile, properties (real estate), meters/replacements, tariffs, and initial readings endpoints."""

from __future__ import annotations

import datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

from fastapi import APIRouter, Depends, HTTPException, Request

import config
from config import local_today
from database import crud, operations
from database.models import (
    ALL_METERS,
    ELECTRICITY_METERS,
    ALL_EXTENDED_TARIFF_TYPES,
    ALL_HOUSING_SERVICES,
    ALL_TARIFF_TYPES,
    IRRIGATION_METERS,
    IRRIGATION_MODE_AFTER_COLD,
    LEGACY_METERS,
    MULTI_ELECTRICITY_METERS,
    SEWERAGE_TARIFF,
    SINGLE_ELECTRICITY_METER,
    TARIFF_LABELS,
    get_apartment_enabled_meters,
    get_apartment_housing_services,
    get_apartment_irrigation_mode,
    resolve_user_display_name,
)
from services.access import (
    get_accessible_apartments,
    has_overdue_meters_for_apartment,
    is_admin,
    user_can_access_apartment,
)
from services.calculations import (
    calculate_billing,
    get_month_base_info,
    get_prev_value,
)
from services.ai_assistant import is_ai_enabled
from services.versioning import get_version_info
from services.notifications import dispatch_notification, notify_tenant_removed
from webapp.auth import WebAppUser, get_current_user
from webapp.schemas import (
    ApartmentCreateBody,
    ApartmentReorderBody,
    ApartmentSettingsBody,
    HistoricalTariffsBody,
    HousingServicesBody,
    TariffEntryUpdateBody,
    InitialReadingsBody,
    MeterDevicesUpdateBody,
    MeterReplacementBody,
    ProfileUpdateBody,
    parse_iso_date,
    require_role,
    serialize_apartment,
    serialize_meter_device,
)

router = APIRouter()
MAX_TARIFF_RATE = Decimal("1000000")


def _validate_enabled_meters(
    raw_meters: list[str] | None,
    property_type: str = "apartment",
    irrigation_mode: str = "parallel",
) -> list[str] | None:
    if raw_meters is None:
        return None
    valid = [m for m in ALL_METERS if m in set(raw_meters)]
    if not valid:
        raise HTTPException(400, "Выберите хотя бы один счётчик для объекта")
    if SINGLE_ELECTRICITY_METER in valid and any(m in valid for m in MULTI_ELECTRICITY_METERS):
        raise HTTPException(400, "Нельзя одновременно выбрать «Один тариф (Т)» и тарифы Т1, Т2, Т3")
    if property_type != "house" and any(m in valid for m in IRRIGATION_METERS):
        raise HTTPException(400, "Счётчик «Полив» доступен только для типа недвижимости «Дом»")
    if (
        any(m in valid for m in IRRIGATION_METERS)
        and irrigation_mode == IRRIGATION_MODE_AFTER_COLD
        and "cold_water" not in valid
    ):
        raise HTTPException(400, "Режим «Полив после ХВС» требует включённого счётчика ХВС")
    return valid


def _validate_effective_configuration(
    property_type: str,
    effective_meters: list[str],
    irrigation_mode: str,
) -> None:
    _validate_enabled_meters(
        effective_meters,
        property_type=property_type,
        irrigation_mode=irrigation_mode,
    )


def _build_canonical_meter_devices(enabled_meters: list[str], devices_map: dict) -> list[dict]:
    """Build physical meter list: T1/T2/T3 collapse into one 't' electricity meter device."""
    result: list[dict] = []
    elec_added = False
    for mt in enabled_meters:
        if mt in ELECTRICITY_METERS:
            if elec_added:
                continue
            elec_added = True
            dev = (
                devices_map.get(SINGLE_ELECTRICITY_METER)
                or devices_map.get("t1")
                or devices_map.get("t2")
                or devices_map.get("t3")
            )
            result.append(serialize_meter_device(SINGLE_ELECTRICITY_METER, dev))
        else:
            result.append(serialize_meter_device(mt, devices_map.get(mt)))
    return result


@router.get("/api/me")
async def api_me(request: Request = None, user: WebAppUser = Depends(get_current_user)):
    apts = await get_accessible_apartments(user.telegram_id)
    tenant_apt_ids = await crud.get_apartment_ids_with_tenants() if user.role != "tenant" else set()
    serialized = []
    for a in apts:
        overdue = await has_overdue_meters_for_apartment(a, include_housing_services=(user.role != "tenant"))
        serialized.append(
            serialize_apartment(
                a,
                has_linked_tenants=(a.id in tenant_apt_ids),
                has_overdue_meters=overdue,
            )
        )

    tz_offset = config.DEFAULT_TIMEZONE_OFFSET
    notif_hour = config.DEFAULT_NOTIFICATION_HOUR
    notif_minute = config.DEFAULT_NOTIFICATION_MINUTE
    target_fam_id = user.family_id or (apts[0].family_id if apts else None)
    if target_fam_id:
        fam = await crud.get_family(target_fam_id)
        if fam is not None:
            tz_offset = int(getattr(fam, "timezone_offset", tz_offset))
            notif_hour = int(getattr(fam, "notification_hour", notif_hour))
            notif_minute = int(getattr(fam, "notification_minute", notif_minute))

    state_bot_user = getattr(getattr(getattr(request, "app", None), "state", None), "bot_username", None)
    bot_username = (state_bot_user or config.BOT_USERNAME or "").lstrip("@")
    vinfo = get_version_info()

    return {
        "user": {
            "telegram_id": user.telegram_id,
            "name": user.name,
            "role": user.role,
            "family_id": user.family_id,
        },
        "apartments": serialized,
        "app_info": {
            "repository": config.REPOSITORY,
            "tg_username": config.TG_USERNAME,
            "bot_username": bot_username,
            "timezone_offset": tz_offset,
            "notification_hour": notif_hour,
            "notification_minute": notif_minute,
            "ai_enabled": is_ai_enabled(),
            "version": vinfo["version"],
            "release_date": vinfo["date"],
            "version_label": vinfo["label"],
        },
    }


@router.put("/api/me/profile")
async def api_update_own_profile(
    body: ProfileUpdateBody,
    user: WebAppUser = Depends(get_current_user),
):
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "Имя не может быть пустым")
    if len(name) > 120:
        raise HTTPException(400, "Имя слишком длинное (максимум 120 символов)")

    try:
        updated = await operations.update_own_profile_atomic(user.telegram_id, name, is_actor_admin=is_admin(user.telegram_id))
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    return {"ok": True, "name": updated.name}


@router.put("/api/apartments/reorder")
async def api_reorder_apartments(
    body: ApartmentReorderBody,
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    requested_ids = list(dict.fromkeys(body.apartment_ids))
    if not requested_ids:
        raise HTTPException(400, "Список объектов не может быть пустым")

    accessible = await get_accessible_apartments(user.telegram_id)
    accessible_ids = {a.id for a in accessible}
    if any(aid not in accessible_ids for aid in requested_ids):
        raise HTTPException(403, "Нет доступа к одному из объектов недвижимости")

    full_order = requested_ids + [a.id for a in accessible if a.id not in set(requested_ids)]
    try:
        updated_ids = await operations.reorder_apartments_atomic(full_order, user.telegram_id)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    return {"ok": True, "apartment_ids": updated_ids}


@router.get("/api/apartments/{apt_id}")
async def api_apartment_detail(apt_id: int, user: WebAppUser = Depends(get_current_user)):
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа к объекту недвижимости")
    apt = await crud.get_apartment(apt_id)
    if not apt:
        raise HTTPException(404, "Объект недвижимости не найден")

    is_tenant = user.role == "tenant"
    enabled_meters = get_apartment_enabled_meters(apt)
    initial = await crud.get_all_initial_readings(apt_id)
    prev_vals = {
        mt: (await get_prev_value(apt_id, mt) if mt in enabled_meters else None)
        for mt in ALL_METERS
    }
    month_base_info = await get_month_base_info(apt_id)
    billing = await calculate_billing(apt_id, include_housing_services=(not is_tenant))
    overdue = await has_overdue_meters_for_apartment(apt, include_housing_services=(not is_tenant))

    if is_tenant:
        return {
            "apartment": serialize_apartment(apt, has_linked_tenants=True, has_overdue_meters=overdue),
            "initial_readings": initial,
            "prev_readings": prev_vals,
            "month_base_info": month_base_info,
            "billing": billing.to_dict(),
            "tenants": [],
            "readings_count": 0,
        }

    tariffs_raw = await crud.get_all_tariffs(apt_id, as_of_date=local_today())
    tariffs = {
        mt: float(tariffs_raw[mt].rate) if tariffs_raw.get(mt) else None
        for mt in ALL_TARIFF_TYPES
    }
    tariff_effective_from = {
        mt: (tariffs_raw[mt].effective_from.isoformat() if tariffs_raw.get(mt) else None)
        for mt in ALL_TARIFF_TYPES
    }
    housing_tariffs_raw = await crud.get_all_tariffs(
        apt_id, as_of_date=local_today(), tariff_types=ALL_HOUSING_SERVICES
    )
    housing_tariffs = {
        svc: int(Decimal(housing_tariffs_raw[svc].rate).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        if housing_tariffs_raw.get(svc) is not None
        else None
        for svc in ALL_HOUSING_SERVICES
    }
    housing_tariff_effective_from = {
        svc: (housing_tariffs_raw[svc].effective_from.isoformat() if housing_tariffs_raw.get(svc) else None)
        for svc in ALL_HOUSING_SERVICES
    }
    housing_prev_charges = await crud.get_latest_service_charges(apt_id)
    tenants = [
        {"telegram_id": t.telegram_id, "name": resolve_user_display_name(t, user.role, user.telegram_id)}
        for t in await crud.get_apartment_tenants(apt_id)
    ]
    readings_count = await crud.get_readings_count(apt_id)
    devices_map = await crud.get_meter_devices(apt_id)
    meter_devices = _build_canonical_meter_devices(enabled_meters, devices_map)
    fam = await crud.get_family(apt.family_id)
    notification_settings = {
        "family_id": apt.family_id,
        "timezone_offset": int(getattr(fam, "timezone_offset", config.DEFAULT_TIMEZONE_OFFSET)) if fam else config.DEFAULT_TIMEZONE_OFFSET,
        "notification_hour": int(getattr(fam, "notification_hour", config.DEFAULT_NOTIFICATION_HOUR)) if fam else config.DEFAULT_NOTIFICATION_HOUR,
        "notification_minute": int(getattr(fam, "notification_minute", config.DEFAULT_NOTIFICATION_MINUTE)) if fam else config.DEFAULT_NOTIFICATION_MINUTE,
    }

    return {
        "apartment": serialize_apartment(apt, has_linked_tenants=bool(tenants), has_overdue_meters=overdue),
        "tariffs": tariffs,
        "tariff_effective_from": tariff_effective_from,
        "housing_tariffs": housing_tariffs,
        "housing_tariff_effective_from": housing_tariff_effective_from,
        "housing_prev_charges": housing_prev_charges,
        "initial_readings": initial,
        "prev_readings": prev_vals,
        "month_base_info": month_base_info,
        "billing": billing.to_dict(),
        "tenants": tenants,
        "readings_count": readings_count,
        "meter_devices": meter_devices,
        "notification_settings": notification_settings,
    }


@router.post("/api/apartments")
async def api_create_apartment(body: ApartmentCreateBody, user: WebAppUser = Depends(get_current_user)):
    require_role(user, ("admin", "landlord"))
    number = body.number.strip()
    if not number:
        raise HTTPException(400, "Укажите номер или название объекта")
    if len(number) > 50:
        raise HTTPException(400, "Название/номер объекта не длиннее 50 символов")

    enabled_meters = _validate_enabled_meters(
        body.enabled_meters,
        property_type=body.property_type,
        irrigation_mode=body.irrigation_mode,
    )
    effective_meters = enabled_meters if enabled_meters is not None else list(LEGACY_METERS)
    _validate_effective_configuration(body.property_type, effective_meters, body.irrigation_mode)

    if is_admin(user.telegram_id):
        family_id = body.family_id
        if family_id is not None:
            if not await crud.get_family(family_id):
                raise HTTPException(404, "Указанная семья не найдена")
        else:
            fams = await crud.get_all_families()
            if len(fams) > 1:
                raise HTTPException(400, "Выберите семью для нового объекта")
            family_id = fams[0].id if fams else (await crud.create_family("Основная семья")).id
    else:
        family_id = user.family_id
        if not family_id:
            raise HTTPException(400, "Администратор должен сначала привязать вас к семье")

    try:
        apt = await operations.create_apartment_atomic(
            number=number,
            family_id=family_id,
            property_type=body.property_type,
            enabled_meters=enabled_meters,
            irrigation_mode=body.irrigation_mode,
            actor_tg_id=user.telegram_id,
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    return {"ok": True, "apartment": serialize_apartment(apt)}


@router.delete("/api/apartments/{apt_id}")
async def api_delete_apartment(
    apt_id: int,
    request: Request,
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа к объекту недвижимости")

    try:
        prop_label, affected_tenants = await operations.delete_apartment_atomic(
            apartment_id=apt_id,
            actor_tg_id=user.telegram_id,
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))

    for tenant_tg_id, fully_removed in affected_tenants:
        await dispatch_notification(
            request,
            notify_tenant_removed(
                request.app.state.bot,
                tenant_tg_id,
                apt_number=prop_label,
                fully_removed=fully_removed,
            ),
            name=f"notify_tenant_removed_{tenant_tg_id}",
        )

    return {
        "ok": True,
        "deleted": prop_label,
        "affected_tenants": len(affected_tenants),
    }


@router.put("/api/apartments/{apt_id}/settings")
async def api_update_settings(
    apt_id: int, body: ApartmentSettingsBody, user: WebAppUser = Depends(get_current_user)
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")

    for val in (
        body.water_submission_day,
        body.electricity_submission_day,
        body.gas_submission_day,
        body.kapremont_submission_day,
        body.garbage_submission_day,
        body.management_company_submission_day,
        body.heating_submission_day,
    ):
        if val is not None and not (1 <= val <= 31):
            raise HTTPException(400, "День подачи должен быть от 1 до 31")

    clean_number: str | None = None
    if body.number is not None:
        clean_number = body.number.strip()
        if not clean_number:
            raise HTTPException(400, "Номер или название объекта не может быть пустым")
        if len(clean_number) > 50:
            raise HTTPException(400, "Название/номер объекта не длиннее 50 символов")

    if (body.tariff_effective_year is None) != (body.tariff_effective_month is None):
        raise HTTPException(400, "Укажите одновременно месяц и год начала действия тарифа")
    tariff_effective_explicit = body.tariff_effective_year is not None and body.tariff_effective_month is not None
    effective_from = (
        datetime.date(body.tariff_effective_year, body.tariff_effective_month, 1)
        if tariff_effective_explicit
        else local_today()
    )

    parsed_tariffs: dict[str, Decimal] = {}
    for mt, raw_rate in body.tariffs.items():
        if mt not in ALL_TARIFF_TYPES or raw_rate in (None, ""):
            continue
        try:
            rate = Decimal(str(raw_rate).strip().replace(" ", "").replace("\u00a0", "").replace(",", "."))
            too_small = rate < Decimal("0") if mt == SEWERAGE_TARIFF else rate <= Decimal("0")
            if not rate.is_finite() or too_small or rate > MAX_TARIFF_RATE:
                raise ValueError
        except (InvalidOperation, ValueError):
            raise HTTPException(400, f"Некорректный тариф для {mt}")
        parsed_tariffs[mt] = rate

    # P1-08: merge partial fields & validate final configuration strictly inside write transaction
    try:
        updated_tariffs = await operations.update_apartment_settings_atomic(
            apartment_id=apt_id,
            water_submission_day=body.water_submission_day,
            electricity_submission_day=body.electricity_submission_day,
            gas_submission_day=body.gas_submission_day,
            kapremont_submission_day=body.kapremont_submission_day,
            garbage_submission_day=body.garbage_submission_day,
            management_company_submission_day=body.management_company_submission_day,
            heating_submission_day=body.heating_submission_day,
            tariffs=parsed_tariffs,
            changed_by=user.telegram_id,
            effective_from=effective_from,
            number=clean_number,
            property_type=body.property_type,
            enabled_meters=body.enabled_meters,
            irrigation_mode=body.irrigation_mode,
            fields_set=set(body.model_fields_set),
            tariff_effective_explicit=tariff_effective_explicit,
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True, "updated_tariffs": updated_tariffs}


_TARIFF_DISPLAY_ORDER: dict[str, int] = {
    mt: idx
    for idx, mt in enumerate(
        (
            "cold_water",
            "hot_water",
            "sewerage",
            "irrigation",
            "t",
            "t1",
            "t2",
            "t3",
            "gas",
            "kapremont",
            "garbage",
            "management_company",
            "heating",
        )
    )
}


@router.put("/api/apartments/{apt_id}/housing-services")
async def api_update_housing_services(
    apt_id: int,
    body: HousingServicesBody,
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")

    services_config = {
        "kapremont": {"enabled": body.kapremont_enabled, "fixed": body.kapremont_fixed},
        "garbage": {"enabled": body.garbage_enabled, "fixed": body.garbage_fixed},
        "management_company": {"enabled": body.management_company_enabled, "fixed": body.management_company_fixed},
        "heating": {"enabled": body.heating_enabled, "fixed": body.heating_fixed},
    }
    raw_rates = {
        "kapremont": body.kapremont_rate,
        "garbage": body.garbage_rate,
        "management_company": body.management_company_rate,
        "heating": body.heating_rate,
    }
    parsed_rates: dict[str, Decimal] = {}
    for svc, raw_val in raw_rates.items():
        if raw_val in (None, ""):
            continue
        try:
            rate = Decimal(str(raw_val).strip().replace(" ", "").replace("\u00a0", "").replace(",", "."))
            if not rate.is_finite() or rate < Decimal("0") or rate > MAX_TARIFF_RATE:
                raise ValueError
        except (InvalidOperation, ValueError):
            raise HTTPException(400, f"Некорректная сумма для {TARIFF_LABELS.get(svc, svc)}")
        parsed_rates[svc] = rate.quantize(Decimal("1"), rounding=ROUND_HALF_UP)

    eff_date = datetime.date(body.effective_year, body.effective_month, 1)
    try:
        updated = await operations.update_housing_services_atomic(
            apartment_id=apt_id,
            services_config=services_config,
            rates=parsed_rates,
            effective_from=eff_date,
            changed_by=user.telegram_id,
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))

    return {"ok": True, "updated_tariffs": updated, "effective_from": eff_date.isoformat()}


@router.get("/api/apartments/{apt_id}/tariffs/history")
async def api_tariff_history(
    apt_id: int,
    category: str = "meters",
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")
    if category == "housing":
        apt = await crud.get_apartment(apt_id)
        housing_cfg = get_apartment_housing_services(apt)
        t_types = tuple(
            svc for svc in ALL_HOUSING_SERVICES
            if housing_cfg[svc]["enabled"] and housing_cfg[svc]["fixed"]
        )
        if not t_types:
            return {"items": []}
    elif category == "all":
        t_types = ALL_EXTENDED_TARIFF_TYPES
    else:
        t_types = ALL_TARIFF_TYPES
    rows = await crud.get_tariff_history(apt_id, limit=500, tariff_types=t_types)
    today = local_today()

    # Compute effective_to, active status (as of today), and future status per tariff_type
    by_type: dict[str, list] = {}
    for r in rows:
        by_type.setdefault(r.tariff_type, []).append(r)

    effective_to_by_id: dict[int, datetime.date | None] = {}
    active_ids: set[int] = set()
    future_ids: set[int] = set()

    for grp in by_type.values():
        grp_asc = sorted(grp, key=lambda x: (x.effective_from, x.id))
        latest_effective_rec = None
        for idx, rec in enumerate(grp_asc):
            next_rec = grp_asc[idx + 1] if idx + 1 < len(grp_asc) else None
            effective_to_by_id[rec.id] = next_rec.effective_from if next_rec else None
            if rec.effective_from <= today:
                latest_effective_rec = rec
            else:
                future_ids.add(rec.id)
        if latest_effective_rec is not None:
            active_ids.add(latest_effective_rec.id)

    def _sort_key(r):
        order_idx = _TARIFF_DISPLAY_ORDER.get(r.tariff_type, 99)
        if r.id in active_ids:
            return (0, order_idx, -r.effective_from.toordinal(), -r.id)
        if r.id in future_ids:
            return (1, r.effective_from.toordinal(), order_idx, -r.id)
        return (2, -r.effective_from.toordinal(), order_idx, -r.id)

    sorted_rows = sorted(rows, key=_sort_key)

    return {
        "items": [
            {
                "id": r.id,
                "tariff_type": r.tariff_type,
                "label": TARIFF_LABELS.get(r.tariff_type, r.tariff_type),
                "rate": float(r.rate),
                "is_active": r.id in active_ids,
                "is_future": r.id in future_ids,
                "effective_from": r.effective_from.strftime("%d.%m.%Y"),
                "effective_from_iso": r.effective_from.isoformat(),
                "effective_year": r.effective_from.year,
                "effective_month": r.effective_from.month,
                "effective_to": (
                    effective_to_by_id[r.id].strftime("%d.%m.%Y")
                    if effective_to_by_id.get(r.id)
                    else None
                ),
                "effective_to_year": (
                    effective_to_by_id[r.id].year if effective_to_by_id.get(r.id) else None
                ),
                "effective_to_month": (
                    effective_to_by_id[r.id].month if effective_to_by_id.get(r.id) else None
                ),
                "changed_by": r.changed_by,
            }
            for r in sorted_rows
        ]
    }


@router.post("/api/apartments/{apt_id}/tariffs/history")
async def api_add_historical_tariffs(
    apt_id: int,
    body: HistoricalTariffsBody,
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")

    apt = await crud.get_apartment(apt_id)
    housing_cfg = get_apartment_housing_services(apt)

    parsed_tariffs: dict[str, Decimal] = {}
    for mt, raw_rate in body.tariffs.items():
        if mt not in ALL_EXTENDED_TARIFF_TYPES or raw_rate in (None, ""):
            continue
        try:
            rate = Decimal(str(raw_rate).strip().replace(" ", "").replace("\u00a0", "").replace(",", "."))
            allow_zero = mt == SEWERAGE_TARIFF or mt in ALL_HOUSING_SERVICES
            too_small = rate < Decimal("0") if allow_zero else rate <= Decimal("0")
            if not rate.is_finite() or too_small or rate > MAX_TARIFF_RATE:
                raise ValueError
            if mt in ALL_HOUSING_SERVICES:
                if not housing_cfg[mt]["enabled"] or not housing_cfg[mt]["fixed"]:
                    raise HTTPException(
                        400,
                        f"Услуга «{TARIFF_LABELS.get(mt, mt)}» не имеет фиксированного тарифа — вносите её в «Истории показаний»",
                    )
                rate = rate.quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        except (InvalidOperation, ValueError):
            raise HTTPException(400, f"Некорректный тариф для {mt}")
        parsed_tariffs[mt] = rate

    if not parsed_tariffs:
        raise HTTPException(400, "Укажите хотя бы один тариф для сохранения")

    eff_date = datetime.date(body.year, body.month, 1)
    try:
        updated = await operations.upsert_historical_tariffs_atomic(
            apartment_id=apt_id,
            tariffs=parsed_tariffs,
            effective_from=eff_date,
            changed_by=user.telegram_id,
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True, "updated_tariffs": updated, "effective_from": eff_date.isoformat()}


@router.put("/api/apartments/{apt_id}/tariffs/history/{tariff_id}")
async def api_update_tariff_history_item(
    apt_id: int,
    tariff_id: int,
    body: TariffEntryUpdateBody,
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")

    try:
        rate = Decimal(str(body.rate).strip().replace(",", "."))
        if not rate.is_finite() or rate < Decimal("0") or rate > MAX_TARIFF_RATE:
            raise ValueError
    except (InvalidOperation, ValueError):
        raise HTTPException(400, "Некорректное значение тарифа")

    eff_date = datetime.date(body.year, body.month, 1)
    try:
        rec = await operations.update_tariff_entry_atomic(
            apartment_id=apt_id,
            tariff_id=tariff_id,
            rate=rate,
            effective_from=eff_date,
            changed_by=user.telegram_id,
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))

    return {
        "ok": True,
        "item": {
            "id": rec.id,
            "tariff_type": rec.tariff_type,
            "label": TARIFF_LABELS.get(rec.tariff_type, rec.tariff_type),
            "rate": float(rec.rate),
            "effective_from": rec.effective_from.strftime("%d.%m.%Y"),
            "effective_year": rec.effective_from.year,
            "effective_month": rec.effective_from.month,
        },
    }


@router.delete("/api/apartments/{apt_id}/tariffs/history/{tariff_id}")
async def api_delete_tariff_history_item(
    apt_id: int,
    tariff_id: int,
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")

    try:
        tariff_type = await operations.delete_tariff_entry_atomic(
            apartment_id=apt_id,
            tariff_id=tariff_id,
            deleted_by=user.telegram_id,
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))

    return {"ok": True, "deleted_id": tariff_id, "tariff_type": tariff_type}


@router.put("/api/apartments/{apt_id}/initial-readings")
async def api_update_initial_readings(
    apt_id: int, body: InitialReadingsBody, user: WebAppUser = Depends(get_current_user)
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")

    readings_map: dict[str, int] = {}
    for mt in ALL_METERS:
        val = getattr(body, mt, None)
        if val is None:
            continue
        if val < 0:
            raise HTTPException(400, f"Начальное показание {mt} не может быть отрицательным")
        readings_map[mt] = val

    if readings_map:
        try:
            await operations.update_initial_readings_atomic(apt_id, readings_map, user.telegram_id)
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))
    return {"ok": True}


@router.get("/api/apartments/{apt_id}/meters")
async def api_get_meter_devices(apt_id: int, user: WebAppUser = Depends(get_current_user)):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")
    apt = await crud.get_apartment(apt_id)
    if not apt:
        raise HTTPException(404, "Объект недвижимости не найден")

    enabled = get_apartment_enabled_meters(apt)
    devices_map = await crud.get_meter_devices(apt_id)
    replacements = await crud.get_meter_replacements(apt_id, limit=20)
    return {
        "devices": _build_canonical_meter_devices(enabled, devices_map),
        "replacements": [
            {
                "id": r.id,
                "meter_type": r.meter_type,
                "replacement_date": r.replacement_date.strftime("%d.%m.%Y"),
                "old_final_value": r.old_final_value,
                "new_initial_value": r.new_initial_value,
                "old_serial_number": r.old_serial_number,
                "new_serial_number": r.new_serial_number,
            }
            for r in replacements
        ],
    }


@router.put("/api/apartments/{apt_id}/meters")
async def api_update_meter_devices(
    apt_id: int,
    body: MeterDevicesUpdateBody,
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")

    parsed_items = []
    for item in body.items:
        due = parse_iso_date(item.verification_due_date)
        parsed_items.append({
            "meter_type": item.meter_type,
            "serial_number": (item.serial_number or "").strip() or None,
            "verification_due_date": due,
            "notify_intervals": list(item.notify_intervals),
        })

    try:
        updated = await operations.upsert_meter_devices_atomic(apt_id, parsed_items, user.telegram_id)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))

    return {"ok": True, "updated": updated}


@router.post("/api/apartments/{apt_id}/meters/replace")
async def api_replace_meter(
    apt_id: int,
    body: MeterReplacementBody,
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")

    due = parse_iso_date(body.new_verification_due_date)
    deduplicated = False
    try:
        if body.tariff_entries is not None:
            reps, deduplicated = await operations.replace_meter_batch_atomic(
                apartment_id=apt_id,
                entries=[e.model_dump() for e in body.tariff_entries],
                actor_tg_id=user.telegram_id,
                replacement_date=local_today(),
                meter_type=body.meter_type,
                new_serial_number=body.new_serial_number,
                new_verification_due_date=due,
                replacement_id=body.replacement_id,
            )
            rep_id = reps[0].id if reps else None
        else:
            if body.old_final_value is None or body.new_initial_value is None:
                raise HTTPException(400, "Укажите конечное показание старого и начальное показание нового счётчика")
            rep, deduplicated = await operations.replace_meter_atomic(
                apartment_id=apt_id,
                meter_type=body.meter_type,
                old_final_value=body.old_final_value,
                new_initial_value=body.new_initial_value,
                actor_tg_id=user.telegram_id,
                replacement_date=local_today(),
                new_serial_number=body.new_serial_number,
                new_verification_due_date=due,
                replacement_id=body.replacement_id,
            )
            rep_id = rep.id
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except operations.ConflictError as e:
        raise HTTPException(409, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))

    billing = await calculate_billing(apt_id)
    return {
        "ok": True,
        "deduplicated": deduplicated,
        "replacement_id": rep_id,
        "billing": billing.to_dict(),
    }
