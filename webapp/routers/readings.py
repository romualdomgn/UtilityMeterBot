"""Meter readings submission, history, correction, and direct photo forwarding (no server storage)."""

from __future__ import annotations

import asyncio
import os
import tempfile
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile

from config import MAX_PHOTO_BYTES, local_today
from database import crud, operations
from database.models import (
    ALL_HOUSING_SERVICES,
    ALL_METERS,
    HOUSING_SERVICE_PLAIN_LABELS,
    METER_LABELS,
    METER_PLAIN_LABELS,
    METER_UNITS,
)
from services.access import user_can_access_apartment
from services.calculations import calculate_apartment_statistics, calculate_billing
from services.notifications import (
    dispatch_notification,
    forward_meter_photo_detailed,
    notify_housing_charges,
    notify_new_readings,
)
from webapp.auth import WebAppUser, get_current_user
from webapp.schemas import (
    ElectricityReadingBody,
    GasReadingBody,
    HistoricalReadingsBody,
    HousingChargeSubmitBody,
    ReadingCorrectionBody,
    WaterReadingBody,
    require_role,
)

router = APIRouter()
CHUNK_SIZE = 64 * 1024
MIN_HISTORY_YEAR = 1970
MAX_HISTORY_YEAR = 2100
_INFLIGHT_PHOTO_USERS: set[int] = set()


def _detect_image_extension(header: bytes) -> str | None:
    """P2-11: accept only Telegram-compatible image formats (JPEG, PNG, WebP, GIF); reject HEIC."""
    if header.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return ".webp"
    if header.startswith((b"GIF87a", b"GIF89a")):
        return ".gif"
    return None


async def _save_meter_group(
    request: Request,
    apt_id: int,
    meters: dict[str, int],
    force: bool,
    submission_id: str | None,
    action: str,
    user: WebAppUser,
    allow_decrease: bool = False,
) -> dict:
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа к объекту недвижимости")
    if not meters:
        raise HTTPException(400, "Укажите хотя бы одно показание счётчика")
    if any(v < 0 for v in meters.values()):
        raise HTTPException(400, "Показания должны быть неотрицательными целыми числами")

    can_force_decrease = user.role in ("admin", "landlord")
    effective_allow_decrease = bool(allow_decrease and can_force_decrease)

    try:
        outcome = await operations.submit_meter_group_atomic(
            apartment_id=apt_id,
            meters=meters,
            submitted_by=user.telegram_id,
            reading_date=local_today(),
            action=action,
            force=force,
            allow_decrease=effective_allow_decrease,
            submission_id=submission_id,
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except operations.ConflictError as e:
        raise HTTPException(409, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))

    if outcome.status == "rejected_decrease":
        if not can_force_decrease:
            warning = (
                "Вы ввели значение меньше, чем уже зафиксировано. "
                "Если счётчик был заменён или ранее допущена ошибка, обратитесь к владельцу объекта."
            )
        else:
            warning = (
                "Вы ввели значение меньше, чем уже зафиксировано.\n"
                "Если это корректировка ошибочно введённого значения, то нажмите «Сохранить».\n"
                "Если заменён счётчик, то перейдите в раздел «Недвижимость» -> «Настройки» "
                "и в разделе «Управление счётчиками» нажмите «Замена счётчика»."
            )
        return {
            "ok": False,
            "rejected_decrease": True,
            "decreased": outcome.decreased,
            "can_open_meters": can_force_decrease,
            "can_force_decrease": can_force_decrease,
            "warning": warning,
        }

    if outcome.status == "needs_confirm_repeat":
        labels = ", ".join(METER_PLAIN_LABELS.get(mt, mt) for mt in outcome.repeated)
        return {
            "ok": False,
            "needs_confirm": True,
            "confirm_reason": "repeat_in_month",
            "repeated": outcome.repeated,
            "warning": (
                f"Показания по счётчикам ({labels}) в этом месяце уже подавались. "
                f"Вы уверены, что хотите сохранить новые значения?"
            ),
        }

    if outcome.status == "saved":
        await dispatch_notification(
            request,
            notify_new_readings(
                request.app.state.bot,
                apt_id,
                meters,
                outcome.prev_meters,
                user.telegram_id,
            ),
            name=f"notify_readings_{apt_id}",
        )

    billing_dict = (await calculate_billing(apt_id)).to_dict()

    return {
        "ok": True,
        "deduplicated": outcome.status == "deduplicated",
        "billing": billing_dict,
    }


@router.post("/api/apartments/{apt_id}/readings/water")
async def api_submit_water(
    apt_id: int,
    body: WaterReadingBody,
    request: Request,
    user: WebAppUser = Depends(get_current_user),
):
    meters = {
        k: v
        for k, v in (
            ("cold_water", body.cold_water),
            ("hot_water", body.hot_water),
            ("irrigation", body.irrigation),
        )
        if v is not None
    }
    if not meters:
        raise HTTPException(400, "Укажите показание хотя бы одного счётчика воды")
    return await _save_meter_group(
        request, apt_id, meters, body.force, body.submission_id, "submit_water", user,
        allow_decrease=body.allow_decrease,
    )


@router.post("/api/apartments/{apt_id}/readings/electricity")
async def api_submit_electricity(
    apt_id: int,
    body: ElectricityReadingBody,
    request: Request,
    user: WebAppUser = Depends(get_current_user),
):
    meters = {
        k: v
        for k, v in (("t", body.t), ("t1", body.t1), ("t2", body.t2), ("t3", body.t3))
        if v is not None
    }
    if not meters:
        raise HTTPException(400, "Укажите показание хотя бы одного тарифа электричества")
    return await _save_meter_group(
        request, apt_id, meters, body.force, body.submission_id, "submit_electricity", user,
        allow_decrease=body.allow_decrease,
    )


@router.post("/api/apartments/{apt_id}/readings/gas")
async def api_submit_gas(
    apt_id: int,
    body: GasReadingBody,
    request: Request,
    user: WebAppUser = Depends(get_current_user),
):
    meters = {"gas": body.gas}
    return await _save_meter_group(
        request, apt_id, meters, body.force, body.submission_id, "submit_gas", user,
        allow_decrease=body.allow_decrease,
    )


@router.get("/api/apartments/{apt_id}/history")
async def api_history(
    apt_id: int,
    year: int | None = Query(default=None),
    month: int | None = Query(default=None),
    user: WebAppUser = Depends(get_current_user),
):
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа")

    if (year is None) != (month is None):
        raise HTTPException(400, "Необходимо указать одновременно год и месяц")

    inc_housing = user.role != "tenant"
    reading_months = await crud.get_reading_months(apt_id)
    if inc_housing:
        svc_months = await crud.get_service_charge_months(apt_id)
        months = sorted(set(reading_months) | set(svc_months), reverse=True)
    else:
        months = reading_months
    if year is not None and month is not None:
        if not (MIN_HISTORY_YEAR <= year <= MAX_HISTORY_YEAR):
            raise HTTPException(400, f"Некорректный год (допустимо {MIN_HISTORY_YEAR}–{MAX_HISTORY_YEAR})")
        if not (1 <= month <= 12):
            raise HTTPException(400, "Некорректный месяц (допустимо 1–12)")
        rows = await crud.get_readings_by_month(apt_id, year, month)
        billing = (await calculate_billing(apt_id, year=year, month=month, include_housing_services=inc_housing)).to_dict()
    else:
        rows = await crud.get_all_readings(apt_id, limit=60)
        billing = (await calculate_billing(apt_id, include_housing_services=inc_housing)).to_dict()

    is_tenant = user.role == "tenant"
    serialized_readings = []
    for r in rows:
        item = {
            "id": r.id,
            "meter_type": r.meter_type,
            "label": METER_LABELS.get(r.meter_type, r.meter_type),
            "unit": METER_UNITS.get(r.meter_type, ""),
            "value": r.value,
            "reading_date": r.reading_date.strftime("%d.%m.%Y"),
            "is_replacement_init": bool(getattr(r, "is_replacement_init", False)),
        }
        if not is_tenant:
            item["submitted_by"] = r.submitted_by
        serialized_readings.append(item)

    return {
        "months": [{"year": y, "month": m} for y, m in months],
        "billing": billing,
        "readings": serialized_readings,
    }


@router.get("/api/apartments/{apt_id}/statistics")
async def api_statistics(
    apt_id: int,
    user: WebAppUser = Depends(get_current_user),
):
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа к объекту недвижимости")
    try:
        return await calculate_apartment_statistics(apt_id, include_housing_services=(user.role != "tenant"))
    except LookupError as e:
        raise HTTPException(404, str(e))


@router.post("/api/apartments/{apt_id}/readings/historical")
async def api_submit_historical_readings(
    apt_id: int,
    body: HistoricalReadingsBody,
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа к объекту недвижимости")

    meters = {
        mt: getattr(body, mt)
        for mt in ALL_METERS
        if getattr(body, mt, None) is not None
    }
    housing_amounts: dict[str, int] = {}
    for svc in ALL_HOUSING_SERVICES:
        raw_val = getattr(body, svc, None)
        if raw_val in (None, ""):
            continue
        try:
            dec_val = Decimal(str(raw_val).strip().replace(" ", "").replace("\u00a0", "").replace(",", "."))
            if not dec_val.is_finite() or dec_val < Decimal("0") or dec_val > Decimal("100000000"):
                raise ValueError
            housing_amounts[svc] = int(dec_val.quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        except (InvalidOperation, ValueError):
            raise HTTPException(400, f"Некорректная сумма для «{HOUSING_SERVICE_PLAIN_LABELS[svc]}»")

    if not meters and not housing_amounts:
        raise HTTPException(400, "Укажите показание счётчика или стоимость услуги")

    try:
        outcome = await operations.submit_historical_readings_atomic(
            apartment_id=apt_id,
            year=body.year,
            month=body.month,
            meters=meters,
            housing_amounts=housing_amounts,
            submitted_by=user.telegram_id,
            today=local_today(),
            force_replace=body.force_replace,
            allow_chronology_override=body.allow_chronology_override,
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))

    if outcome.status == "needs_confirm_replace":
        lbl_list = [METER_PLAIN_LABELS.get(mt, mt) for mt in outcome.existing_meters] + [
            HOUSING_SERVICE_PLAIN_LABELS.get(svc, svc) for svc in outcome.existing_services
        ]
        labels = ", ".join(lbl_list)
        return {
            "ok": False,
            "needs_confirm_replace": True,
            "existing_meters": outcome.existing_meters,
            "existing_services": outcome.existing_services,
            "warning": (
                f"За {body.month:02d}.{body.year} уже есть сохранённые данные ({labels}). "
                f"Заменить их новыми значениями?"
            ),
        }

    if outcome.status == "needs_confirm_chronology":
        lines = []
        for v in outcome.violations:
            lbl = METER_PLAIN_LABELS.get(v["meter_type"], v["meter_type"])
            if v["kind"] == "less_than_prev":
                lines.append(f"{lbl}: {v['value']} меньше более раннего показания {v['neighbor_value']} (от {v['neighbor_date']})")
            else:
                lines.append(f"{lbl}: {v['value']} больше более позднего показания {v['neighbor_value']} (от {v['neighbor_date']})")
        return {
            "ok": False,
            "needs_confirm_chronology": True,
            "violations": outcome.violations,
            "warning": (
                "Обнаружено расхождение с соседними месяцами:\n"
                + "\n".join(f"• {ln}" for ln in lines)
                + "\n\nВсё равно сохранить эти показания?"
            ),
        }

    billing = (
        await calculate_billing(apt_id, year=body.year, month=body.month, include_housing_services=True)
    ).to_dict()
    return {"ok": True, "saved_count": outcome.saved_count, "billing": billing}


@router.put("/api/readings/{reading_id}")
async def api_correct_reading(
    reading_id: int, body: ReadingCorrectionBody, user: WebAppUser = Depends(get_current_user)
):
    require_role(user, ("admin", "landlord"))
    if body.value < 0:
        raise HTTPException(400, "Значение не может быть отрицательным")
    reading = await crud.get_reading_by_id(reading_id)
    if not reading:
        raise HTTPException(404, "Показание не найдено")
    if not await user_can_access_apartment(user.telegram_id, reading.apartment_id):
        raise HTTPException(403, "Нет доступа")

    try:
        _, old_val, new_val = await operations.correct_reading_atomic(
            reading_id, body.value, user.telegram_id
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True, "old_value": old_val, "new_value": new_val}


@router.post("/api/apartments/{apt_id}/photo")
async def api_upload_photo(
    apt_id: int,
    request: Request,
    file: UploadFile = File(...),
    comment: str = Form(default="", max_length=500),
    user: WebAppUser = Depends(get_current_user),
):
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа к объекту недвижимости")

    if user.telegram_id in _INFLIGHT_PHOTO_USERS:
        raise HTTPException(429, "Предыдущее фото ещё отправляется. Подождите несколько секунд.")

    content_len = getattr(request, "headers", {}).get("content-length")
    if content_len:
        try:
            if int(content_len) > MAX_PHOTO_BYTES + 1024 * 1024:
                raise HTTPException(413, "Файл превышает максимально допустимый размер 10 МБ")
        except ValueError:
            pass

    _INFLIGHT_PHOTO_USERS.add(user.telegram_id)
    tmp_path: Path | None = None
    total_size = 0
    detected_ext: str | None = None
    fd = None
    try:
        first_chunk = await file.read(CHUNK_SIZE)
        if not first_chunk:
            raise HTTPException(400, "Файл пуст")
        detected_ext = _detect_image_extension(first_chunk)
        if detected_ext is None:
            raise HTTPException(
                400,
                "Неподдерживаемый формат файла. Загрузите изображение в формате JPEG, PNG, WebP или GIF.",
            )

        fd_num, raw_name = tempfile.mkstemp(prefix=f"umb_photo_{apt_id}_", suffix=detected_ext)
        tmp_path = Path(raw_name)
        fd = os.fdopen(fd_num, "wb")

        chunk = first_chunk
        while chunk:
            total_size += len(chunk)
            if total_size > MAX_PHOTO_BYTES:
                raise HTTPException(413, "Файл превышает максимально допустимый размер 10 МБ")
            await asyncio.to_thread(fd.write, chunk)
            chunk = await file.read(CHUNK_SIZE)

        await asyncio.to_thread(fd.close)
        fd = None

        # P1-03: re-verify access right before forwarding to Telegram
        if not await user_can_access_apartment(user.telegram_id, apt_id):
            raise HTTPException(403, "Нет доступа к объекту недвижимости")
        apt = await crud.get_apartment(apt_id)
        if not apt:
            raise HTTPException(404, "Объект недвижимости не найден")

        delivery = await forward_meter_photo_detailed(
            bot=request.app.state.bot,
            apt_id=apt_id,
            filepath=tmp_path,
            sender_tg_id=user.telegram_id,
            sender_name=user.name,
            comment=comment,
        )
        await crud.add_audit_log(
            user.telegram_id,
            "upload_photo_webapp",
            f"Объект id={apt_id}, отправлено={delivery['sent']}/{delivery['attempted']}",
            family_id=apt.family_id,
        )
        return {
            "ok": True,
            "recipients_count": delivery["sent"],
            "attempted": delivery["attempted"],
            "sent": delivery["sent"],
            "failed": delivery["failed"],
        }
    finally:
        _INFLIGHT_PHOTO_USERS.discard(user.telegram_id)
        if fd is not None:
            try:
                fd.close()
            except OSError:
                pass
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass


@router.post("/api/apartments/{apt_id}/readings/housing")
async def api_submit_housing_services(
    apt_id: int,
    body: HousingChargeSubmitBody,
    request: Request,
    user: WebAppUser = Depends(get_current_user),
):
    require_role(user, ("admin", "landlord"))
    if not await user_can_access_apartment(user.telegram_id, apt_id):
        raise HTTPException(403, "Нет доступа к объекту недвижимости")

    parsed_amounts: dict[str, int] = {}
    for svc in ALL_HOUSING_SERVICES:
        raw_val = getattr(body, svc, None)
        if raw_val in (None, ""):
            continue
        try:
            dec_val = Decimal(str(raw_val).strip().replace(" ", "").replace("\u00a0", "").replace(",", "."))
            if not dec_val.is_finite() or dec_val < Decimal("0") or dec_val > Decimal("100000000"):
                raise ValueError
            parsed_amounts[svc] = int(dec_val.quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        except (InvalidOperation, ValueError):
            raise HTTPException(400, f"Некорректная сумма для «{HOUSING_SERVICE_PLAIN_LABELS[svc]}»")

    if not parsed_amounts:
        raise HTTPException(400, "Введите сумму хотя бы по одной услуге")

    today = local_today()
    try:
        outcome = await operations.submit_housing_services_atomic(
            apartment_id=apt_id,
            amounts=parsed_amounts,
            submitted_by=user.telegram_id,
            today=today,
            force=body.force,
        )
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))

    if outcome.status == "needs_confirm":
        labels = ", ".join(HOUSING_SERVICE_PLAIN_LABELS[s] for s in outcome.existing_services)
        return {
            "ok": False,
            "needs_confirm": True,
            "existing_services": outcome.existing_services,
            "warning": f"В этом месяце уже внесены суммы ({labels}). Заменить их новыми значениями?",
        }

    billing = (await calculate_billing(apt_id, include_housing_services=True)).to_dict()
    if getattr(request, "app", None) is not None and getattr(request.app.state, "bot", None) is not None:
        await dispatch_notification(
            request,
            notify_housing_charges(
                request.app.state.bot,
                apt_id,
                outcome.saved_amounts,
                user.telegram_id,
            ),
            name="notify_housing_charges",
        )

    return {"ok": True, "saved_amounts": outcome.saved_amounts, "billing": billing}
