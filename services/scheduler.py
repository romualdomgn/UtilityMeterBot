"""APScheduler background jobs: per-family reminders, lease expirations, meter verifications, DB backup, catch-up."""

from __future__ import annotations

import asyncio
import calendar
import datetime
import logging
from html import escape as h
from weakref import WeakKeyDictionary

from aiogram import Bot
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from sqlalchemy import select

import config
from config import BOT_TZ, local_now, local_today
from database import crud
from database.models import (
    Apartment,
    ELECTRICITY_METERS,
    Family,
    ALL_HOUSING_SERVICES,
    GAS_METERS,
    HOUSING_SERVICE_LABELS,
    HOUSING_SERVICE_PLAIN_LABELS,
    METER_PLAIN_LABELS,
    RENT_REMINDER_AFTER_DAYS,
    RENT_REMINDER_DAY_BEFORE,
    RENT_REMINDER_ON_DAY,
    WATER_SUBMISSION_METERS,
    format_property_genitive,
    format_property_short,
    get_apartment_enabled_meters,
    get_apartment_housing_services,
    parse_notify_intervals,
)
from services.access import (
    get_notification_recipients,
    is_active_tenant_recipient,
    is_lease_active_for_apartment,
)
from services.backup import cleanup_old_photos, create_backup
from services.calculations import fmt_date
from services.notifications import webapp_open_kb
from services.versioning import refresh_version_info

logger = logging.getLogger(__name__)
_JOB_LOCKS: WeakKeyDictionary[asyncio.AbstractEventLoop, dict[str, asyncio.Lock]] = WeakKeyDictionary()
CATCHUP_PAST_DAYS = 3


def _get_job_lock(job_key: str) -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    per_loop = _JOB_LOCKS.get(loop)
    if per_loop is None:
        per_loop = {}
        _JOB_LOCKS[loop] = per_loop
    lock = per_loop.get(job_key)
    if lock is None:
        lock = asyncio.Lock()
        per_loop[job_key] = lock
    return lock


def family_timezone(fam: Family | None) -> datetime.timezone:
    offset = (
        getattr(fam, "timezone_offset", None)
        if fam is not None
        else None
    )
    if offset is None:
        return config.BOT_TZ
    return datetime.timezone(datetime.timedelta(hours=int(offset)))


def effective_submission_day(configured_day: int, year: int, month: int) -> int:
    return min(configured_day, calendar.monthrange(year, month)[1])


def subtract_months(dt: datetime.date, months: int) -> datetime.date:
    total = dt.year * 12 + (dt.month - 1) - months
    year, month_zero = divmod(total, 12)
    month = month_zero + 1
    day = min(dt.day, calendar.monthrange(year, month)[1])
    return datetime.date(year, month, day)


def verification_reminder_dates(due_date: datetime.date, intervals: list[str]) -> dict[str, datetime.date]:
    mapping: dict[str, datetime.date] = {}
    for iv in intervals:
        if iv == "6m":
            mapping[iv] = subtract_months(due_date, 6)
        elif iv == "3m":
            mapping[iv] = subtract_months(due_date, 3)
        elif iv == "1m":
            mapping[iv] = subtract_months(due_date, 1)
        elif iv == "1w":
            mapping[iv] = due_date - datetime.timedelta(days=7)
    return mapping


VERIFICATION_REMINDER_PHRASES = {
    "6m": "через полгода",
    "3m": "через 3 месяца",
    "1m": "через месяц",
    "1w": "через неделю",
}


def _created_after_date(obj, target_date: datetime.date) -> bool:
    """Return True if record was created strictly after target_date (skip historical catch-up)."""
    created = getattr(obj, "created_at", None)
    if isinstance(created, datetime.datetime):
        return created.date() > target_date
    return False


async def _get_apartment_reminder_recipients_split(apt: Apartment) -> tuple[list[int], list[int]]:
    """Return (owner_ids, tenant_only_ids) for role-aware reminder delivery."""
    owner_ids = await get_notification_recipients(apt.id)
    tenant_ids: list[int] = []
    if is_lease_active_for_apartment(apt):
        for tenant in await crud.get_apartment_tenants(apt.id):
            if not is_active_tenant_recipient(tenant, apt.family_id):
                continue
            if tenant.telegram_id not in owner_ids and tenant.telegram_id not in tenant_ids:
                tenant_ids.append(tenant.telegram_id)
    return owner_ids, tenant_ids


async def _get_apartment_reminder_recipients(apt: Apartment) -> list[int]:
    owners, tenants = await _get_apartment_reminder_recipients_split(apt)
    return owners + tenants


def _build_consolidated_reminder(items: list[dict], prop_label: str, apt_id: int) -> tuple[str, object]:
    """Build either the classic single-item message or a consolidated multi-item reminder."""
    if len(items) == 1:
        it = items[0]
        kb = webapp_open_kb(it["button_label"], tab=it["tab"], apt_id=apt_id)
        return it["single_text"], kb

    any_overdue = any(it["is_overdue"] for it in items)
    header = (
        f"⚠️ Внимание! Напоминание на сегодня ({prop_label}):"
        if any_overdue
        else f"📋 Напоминание на сегодня ({prop_label}) — пора внести данные:"
    )
    bullets = [f"• {it['bullet']}" for it in items]
    text = header + "\n" + "\n".join(bullets)
    first_tab = items[0]["tab"]
    kb = webapp_open_kb("💧 Открыть раздел подачи", tab=first_tab, apt_id=apt_id)
    return text, kb


async def check_meter_reminders(
    bot: Bot,
    today: datetime.date | None = None,
    family_id: int | None = None,
) -> None:
    """Send daily meter and housing-service reminders; combine same-day items into one message per recipient."""
    cur = today or local_today()
    async with crud.UnitOfWork() as s:
        stmt = select(Apartment)
        if family_id is not None:
            stmt = stmt.where(Apartment.family_id == family_id)
        result = await s.execute(stmt)
        apartments = result.scalars().all()

    for apt in apartments:
        try:
            enabled = set(get_apartment_enabled_meters(apt))
            prop_label = h(format_property_short(apt))
            meter_items: list[dict] = []
            owner_extra_items: list[dict] = []

            meter_defs = (
                (
                    apt.water_submission_day,
                    [m for m in WATER_SUBMISSION_METERS if m in enabled],
                    f"💧 Пора подавать показания водомеров ({prop_label}).",
                    f"⚠️ Внимание! Показания водомеров не были поданы в срок ({prop_label}).",
                    "💧 Показания водомеров",
                    "💧 Внести показания воды",
                    "water",
                ),
                (
                    apt.electricity_submission_day,
                    [m for m in ELECTRICITY_METERS if m in enabled],
                    f"⚡ Пора подавать показания электрического счётчика ({prop_label}).",
                    f"⚠️ Внимание! Показания электрического счётчика не были поданы в срок ({prop_label}).",
                    "⚡ Показания электрического счётчика",
                    "⚡ Внести показания электричества",
                    "electricity",
                ),
                (
                    apt.gas_submission_day,
                    [m for m in GAS_METERS if m in enabled],
                    f"🔥 Пора подавать показания газового счётчика ({prop_label}).",
                    f"⚠️ Внимание! Показания газового счётчика не были поданы в срок ({prop_label}).",
                    "🔥 Показания газового счётчика",
                    "🔥 Внести показания газа",
                    "gas",
                ),
            )

            for configured_day, active_meters, on_day_txt, overdue_txt, bullet_base, btn_lbl, tab in meter_defs:
                if not configured_day or not active_meters:
                    continue
                if await crud.has_readings_this_month(apt.id, active_meters, today=cur):
                    continue
                eff_day = effective_submission_day(configured_day, cur.year, cur.month)
                if cur.day == eff_day:
                    meter_items.append({
                        "single_text": on_day_txt,
                        "bullet": bullet_base,
                        "button_label": btn_lbl,
                        "tab": tab,
                        "is_overdue": False,
                    })
                elif cur.day > eff_day and (cur.day - eff_day) % 3 == 0:
                    meter_items.append({
                        "single_text": overdue_txt,
                        "bullet": f"{bullet_base} (просрочено)",
                        "button_label": btn_lbl,
                        "tab": tab,
                        "is_overdue": True,
                    })

            # Housing services (kapremont, garbage, management_company) — owners only, BOTH fixed and non-fixed
            housing_cfg = get_apartment_housing_services(apt)
            for svc in ALL_HOUSING_SERVICES:
                scfg = housing_cfg[svc]
                if not scfg["enabled"] or not scfg["submission_day"]:
                    continue
                eff_day = effective_submission_day(scfg["submission_day"], cur.year, cur.month)
                svc_label = HOUSING_SERVICE_LABELS[svc]
                svc_plain = HOUSING_SERVICE_PLAIN_LABELS[svc]
                if scfg["fixed"]:
                    if cur.day == eff_day:
                        owner_extra_items.append({
                            "single_text": f"{svc_label}: напоминание по фиксированному тарифу ({prop_label}).",
                            "bullet": f"{svc_label} (фиксированный тариф)",
                            "button_label": "📊 Открыть обзор",
                            "tab": "dashboard",
                            "is_overdue": False,
                        })
                else:
                    if await crud.has_service_charge_this_month(apt.id, svc, today=cur):
                        continue
                    if cur.day == eff_day:
                        owner_extra_items.append({
                            "single_text": f"{svc_label}: пора внести сумму за месяц ({prop_label}).",
                            "bullet": f"{svc_label} (внести сумму)",
                            "button_label": f"🏢 Внести: {svc_plain}",
                            "tab": "housing",
                            "is_overdue": False,
                        })
                    elif cur.day > eff_day and (cur.day - eff_day) % 3 == 0:
                        owner_extra_items.append({
                            "single_text": f"⚠️ Внимание! Сумма по услуге «{svc_plain}» не была внесена в срок ({prop_label}).",
                            "bullet": f"{svc_label} (просрочено)",
                            "button_label": f"🏢 Внести: {svc_plain}",
                            "tab": "housing",
                            "is_overdue": True,
                        })

            if not meter_items and not owner_extra_items:
                continue

            owner_ids, tenant_ids = await _get_apartment_reminder_recipients_split(apt)
            owner_items = meter_items + owner_extra_items
            if owner_items and owner_ids:
                text, kb = _build_consolidated_reminder(owner_items, prop_label, apt.id)
                for uid in owner_ids:
                    try:
                        await bot.send_message(chat_id=uid, text=text, reply_markup=kb, parse_mode="HTML")
                    except Exception as e:
                        logger.warning("Owner reminder failed for %s: %s", uid, e)

            if meter_items and tenant_ids:
                text, kb = _build_consolidated_reminder(meter_items, prop_label, apt.id)
                for uid in tenant_ids:
                    try:
                        await bot.send_message(chat_id=uid, text=text, reply_markup=kb, parse_mode="HTML")
                    except Exception as e:
                        logger.warning("Tenant reminder failed for %s: %s", uid, e)
        except Exception:
            logger.exception("EXC-01: meter reminder failed for apartment id=%s", getattr(apt, "id", "?"))
            continue


async def check_lease_expirations(
    bot: Bot,
    today: datetime.date | None = None,
    family_id: int | None = None,
    is_catchup: bool = False,
) -> None:
    cur = today or local_today()
    in_seven_days = cur + datetime.timedelta(days=7)

    async with crud.UnitOfWork() as s:
        stmt = select(Apartment).where(Apartment.agreement_date_finish.isnot(None))
        if family_id is not None:
            stmt = stmt.where(Apartment.family_id == family_id)
        result = await s.execute(stmt)
        apartments = result.scalars().all()

    for apt in apartments:
        try:
            if is_catchup and _created_after_date(apt, cur):
                continue
            agr_no = h(apt.agreement_no or "б/н")
            date_start = fmt_date(apt.agreement_date_start)
            date_finish = fmt_date(apt.agreement_date_finish)
            prop_label = h(format_property_short(apt))
            msg_text = None

            if apt.agreement_date_finish == in_seven_days:
                if is_catchup:
                    msg_text = (
                        f"⏳ Срок найма объекта {prop_label} по договору №{agr_no} от {date_start} "
                        f"завершается {date_finish}. Не забудьте продлить договор либо удалить нанимателя."
                    )
                else:
                    msg_text = (
                        f"⏳ Срок найма объекта {prop_label} по договору №{agr_no} от {date_start} "
                        f"завершится через неделю. Не забудьте продлить договор либо удалить нанимателя."
                    )
            elif apt.agreement_date_finish == cur:
                if is_catchup:
                    msg_text = (
                        f"⚠️ {prop_label}: Срок действия договора найма №{agr_no} от {date_start} "
                        f"завершился {date_finish}. В разделе управления недвижимостью укажите новые данные "
                        f"договора найма либо удалите нанимателя, если он больше не проживает "
                        f"(доступ к боту у нанимателя будет прекращён)."
                    )
                else:
                    msg_text = (
                        f"⚠️ {prop_label}: Договор найма №{agr_no} от {date_start} заканчивается сегодня. "
                        f"В разделе управления недвижимостью укажите новые данные договора найма либо удалите "
                        f"нанимателя, если он больше не проживает (доступ к боту у нанимателя будет прекращён)."
                    )

            if msg_text:
                for uid in await get_notification_recipients(apt.id):
                    try:
                        await bot.send_message(
                            chat_id=uid,
                            text=msg_text,
                            reply_markup=webapp_open_kb("📱 Открыть управление договором", tab="apartments", apt_id=apt.id),
                            parse_mode="HTML",
                        )
                    except Exception as e:
                        logger.warning("Lease notice failed for %s: %s", uid, e)
        except Exception:
            logger.exception("EXC-01: lease expiration check failed for apartment id=%s", getattr(apt, "id", "?"))
            continue


async def check_meter_verifications(
    bot: Bot,
    today: datetime.date | None = None,
    family_id: int | None = None,
    is_catchup: bool = False,
) -> None:
    cur = today or local_today()
    pairs = await crud.get_all_meter_devices_with_apartments()
    if family_id is not None:
        pairs = [(dev, apt) for dev, apt in pairs if apt.family_id == family_id]

    # P2-02: if an apartment has canonical electricity device 't', ignore legacy t1/t2/t3 duplicates
    apts_with_canonical_elec = {
        apt.id for dev, apt in pairs if dev.meter_type == "t" and dev.verification_due_date
    }
    sent_keys: set[tuple[int, str, datetime.date]] = set()

    for dev, apt in pairs:
        try:
            if not dev.verification_due_date:
                continue
            if is_catchup and _created_after_date(apt, cur):
                continue
            enabled = set(get_apartment_enabled_meters(apt))
            is_elec_dev = dev.meter_type in ELECTRICITY_METERS
            if is_elec_dev:
                if not any(em in enabled for em in ELECTRICITY_METERS):
                    continue
                if dev.meter_type != "t" and apt.id in apts_with_canonical_elec:
                    continue
            elif dev.meter_type not in enabled:
                continue

            canonical_mt = "t" if is_elec_dev else dev.meter_type
            dedup_key = (apt.id, canonical_mt, dev.verification_due_date)
            if dedup_key in sent_keys:
                continue

            intervals = parse_notify_intervals(dev.notify_intervals)
            if not intervals:
                continue

            targets = verification_reminder_dates(dev.verification_due_date, intervals)
            matched_phrase = None
            for iv, target_dt in targets.items():
                if target_dt == cur:
                    matched_phrase = VERIFICATION_REMINDER_PHRASES[iv]
                    break
            if matched_phrase is None and dev.verification_due_date == cur:
                matched_phrase = "сегодня"
            if matched_phrase is None:
                continue

            sent_keys.add(dedup_key)
            device_names = {
                "cold_water": "Водомер холодной воды",
                "hot_water": "Водомер горячей воды",
                "irrigation": "Поливной водомер",
                "t": "Электрический счётчик",
                "gas": "Газовый счётчик",
            }
            meter_name = h(device_names.get(canonical_mt, METER_PLAIN_LABELS.get(canonical_mt, canonical_mt)))
            prop_label = h(format_property_short(apt))
            serial_part = f" (№ {h(dev.serial_number)})" if dev.serial_number else ""
            due_str = fmt_date(dev.verification_due_date)
            if is_catchup:
                due_line = f"Срок поверки истекает <b>{due_str}</b>."
            else:
                due_line = f"Срок поверки истекает {matched_phrase} (<b>{due_str}</b>)."
            msg_text = (
                f"🔧 <b>Напоминание о поверке/замене счётчика</b>\n"
                f"Объект: <b>{prop_label}</b>\n"
                f"Счётчик: <b>{meter_name}</b>{serial_part}\n"
                f"{due_line}"
            )
            for uid in await get_notification_recipients(apt.id):
                try:
                    await bot.send_message(
                        chat_id=uid,
                        text=msg_text,
                        reply_markup=webapp_open_kb("🔧 Управление счётчиками", tab="apartments", apt_id=apt.id),
                        parse_mode="HTML",
                    )
                except Exception as e:
                    logger.warning("Verification reminder failed for %s: %s", uid, e)
        except Exception:
            logger.exception(
                "EXC-01: meter verification check failed for apartment id=%s meter=%s",
                getattr(apt, "id", "?"),
                getattr(dev, "meter_type", "?"),
            )
            continue


def effective_payment_date(configured_day: int, year: int, month: int) -> datetime.date:
    """Resolve monthly payment date clamping 29/30/31 to the last day of short months."""
    return datetime.date(year, month, min(configured_day, calendar.monthrange(year, month)[1]))


def match_rent_payment_reminder(
    configured_day: int | None,
    mode: str | None,
    days_after: int | None,
    cur: datetime.date,
) -> datetime.date | None:
    """Return the matched monthly payment date if a reminder should be sent on `cur`, else None."""
    if not configured_day or not (1 <= configured_day <= 31) or not mode:
        return None
    if mode == RENT_REMINDER_DAY_BEFORE:
        tomorrow = cur + datetime.timedelta(days=1)
        pay_dt = effective_payment_date(configured_day, tomorrow.year, tomorrow.month)
        return pay_dt if pay_dt == tomorrow else None
    if mode == RENT_REMINDER_ON_DAY:
        pay_dt = effective_payment_date(configured_day, cur.year, cur.month)
        return pay_dt if pay_dt == cur else None
    if mode == RENT_REMINDER_AFTER_DAYS:
        if not days_after or not (1 <= days_after <= 20):
            return None
        candidate = cur - datetime.timedelta(days=days_after)
        pay_dt = effective_payment_date(configured_day, candidate.year, candidate.month)
        return pay_dt if pay_dt == candidate else None
    return None


async def check_rent_payment_reminders(
    bot: Bot,
    today: datetime.date | None = None,
    family_id: int | None = None,
    is_catchup: bool = False,
) -> None:
    """Send monthly rent payment reminders at each family's configured local notification time."""
    cur = today or local_today()
    async with crud.UnitOfWork() as s:
        stmt = select(Apartment).where(
            Apartment.rent_reminder_enabled.is_(True),
            Apartment.rent_payment_day.isnot(None),
        )
        if family_id is not None:
            stmt = stmt.where(Apartment.family_id == family_id)
        result = await s.execute(stmt)
        apartments = result.scalars().all()

    for apt in apartments:
        try:
            if is_catchup and _created_after_date(apt, cur):
                continue
            if not is_lease_active_for_apartment(apt):
                continue
            pay_dt = match_rent_payment_reminder(
                apt.rent_payment_day,
                apt.rent_reminder_mode,
                apt.rent_reminder_days_after,
                cur,
            )
            if pay_dt is None:
                continue

            tenants = [
                t for t in await crud.get_apartment_tenants(apt.id)
                if is_active_tenant_recipient(t, apt.family_id)
            ]
            recipients: list[int] = [t.telegram_id for t in tenants]

            for uid in await get_notification_recipients(apt.id):
                if uid not in recipients:
                    recipients.append(uid)

            if not recipients:
                continue

            prop_gen = h(format_property_genitive(apt))
            pay_str = fmt_date(pay_dt)

            if apt.rent_reminder_mode == RENT_REMINDER_DAY_BEFORE:
                if is_catchup:
                    msg_text = (
                        f"💳 <b>Напоминание об оплате найма</b>\n"
                        f"Дата ежемесячного платежа за наём <b>{prop_gen}</b> — <b>{pay_str}</b>. "
                        f"Пожалуйста, не забудьте произвести оплату."
                    )
                else:
                    msg_text = (
                        f"💳 <b>Напоминание об оплате найма</b>\n"
                        f"Завтра (<b>{pay_str}</b>) наступает дата ежемесячного платежа "
                        f"за наём <b>{prop_gen}</b>. Пожалуйста, не забудьте произвести оплату."
                    )
            elif apt.rent_reminder_mode == RENT_REMINDER_ON_DAY:
                if is_catchup:
                    msg_text = (
                        f"💳 <b>Напоминание об оплате найма</b>\n"
                        f"Дата ежемесячного платежа за наём <b>{prop_gen}</b> — <b>{pay_str}</b>. "
                        f"Пожалуйста, произведите оплату."
                    )
                else:
                    msg_text = (
                        f"💳 <b>Напоминание об оплате найма</b>\n"
                        f"Сегодня (<b>{pay_str}</b>) наступает дата ежемесячного платежа "
                        f"за наём <b>{prop_gen}</b>. Пожалуйста, произведите оплату."
                    )
            else:
                msg_text = (
                    f"⚠️ <b>Напоминание об оплате найма</b>\n"
                    f"Напоминаем о необходимости произвести ежемесячную плату "
                    f"за наём <b>{prop_gen}</b> (дата ежемесячного платежа: <b>{pay_str}</b>, "
                    f"прошло дней: <b>{apt.rent_reminder_days_after}</b>)."
                )

            for uid in recipients:
                try:
                    await bot.send_message(chat_id=uid, text=msg_text, parse_mode="HTML")
                except Exception as e:
                    logger.warning("Rent payment reminder failed for %s: %s", uid, e)
        except Exception:
            logger.exception("EXC-01: rent payment reminder failed for apartment id=%s", getattr(apt, "id", "?"))
            continue


async def _run_daily_backup_and_cleanup() -> None:
    """P2-12: run daily incremental SQLite backup and clean up any legacy local meter photos."""
    await create_backup(skip_if_unchanged=True)
    await cleanup_old_photos()


async def _run_job_once_today(job_key: str, fn, *args, run_date: datetime.date | None = None, **kwargs) -> bool:
    """P2-03: serialize cron & startup catch-up per job_key so concurrent triggers cannot overlap."""
    cur = run_date or local_today()
    async with _get_job_lock(job_key):
        if await crud.has_scheduler_run(job_key, cur):
            return False
        await fn(*args, **kwargs)
        await crud.record_scheduler_run(job_key, cur)
        return True


async def run_daily_meter_reminders(bot: Bot) -> None:
    await _run_job_once_today("meter_reminders", check_meter_reminders, bot)


async def run_daily_lease_expirations(bot: Bot) -> None:
    await _run_job_once_today("lease_expirations", check_lease_expirations, bot)


async def run_daily_meter_verifications(bot: Bot) -> None:
    await _run_job_once_today("meter_verifications", check_meter_verifications, bot)


async def run_daily_rent_payment_reminders(bot: Bot) -> None:
    await _run_job_once_today("rent_payment_reminders", check_rent_payment_reminders, bot)


async def run_daily_backup() -> None:
    await _run_job_once_today("daily_backup", _run_daily_backup_and_cleanup)


async def run_family_notifications_tick(
    bot: Bot,
    now_utc: datetime.datetime | None = None,
    include_past_days: int = 0,
) -> list[str]:
    """Run all notification jobs for each family according to its own timezone and configured time."""
    utc_now = now_utc or datetime.datetime.now(datetime.timezone.utc)
    if utc_now.tzinfo is None:
        utc_now = utc_now.replace(tzinfo=datetime.timezone.utc)
    else:
        utc_now = utc_now.astimezone(datetime.timezone.utc)

    families = await crud.get_all_families()
    executed_keys: list[str] = []

    exact_date_jobs = (
        ("lease_expirations", check_lease_expirations),
        ("meter_verifications", check_meter_verifications),
        ("rent_payment_reminders", check_rent_payment_reminders),
    )

    for fam in families:
        fam_tz = family_timezone(fam)
        fam_now = utc_now.astimezone(fam_tz)
        fam_today = fam_now.date()
        target_hm = (
            int(getattr(fam, "notification_hour", config.DEFAULT_NOTIFICATION_HOUR)),
            int(getattr(fam, "notification_minute", config.DEFAULT_NOTIFICATION_MINUTE)),
        )

        # BUG-07: catch up missed exact-date notifications from the past 1..include_past_days days
        for delta in range(include_past_days, 0, -1):
            past_day = fam_today - datetime.timedelta(days=delta)
            for base_key, fn in exact_date_jobs:
                scoped_key = f"{base_key}:f{fam.id}"
                try:
                    ran = await _run_job_once_today(
                        scoped_key,
                        fn,
                        bot,
                        run_date=past_day,
                        today=past_day,
                        family_id=fam.id,
                        is_catchup=True,
                    )
                    if ran and base_key not in executed_keys:
                        executed_keys.append(base_key)
                except Exception as e:
                    logger.warning("Past-day catch-up failed for %s (%s): %s", scoped_key, past_day, e)

        if (fam_now.hour, fam_now.minute) >= target_hm:
            daily_jobs = (
                ("meter_reminders", check_meter_reminders, {"today": fam_today, "family_id": fam.id}),
                ("lease_expirations", check_lease_expirations, {"today": fam_today, "family_id": fam.id}),
                ("meter_verifications", check_meter_verifications, {"today": fam_today, "family_id": fam.id}),
                ("rent_payment_reminders", check_rent_payment_reminders, {"today": fam_today, "family_id": fam.id}),
            )
            for base_key, fn, kw in daily_jobs:
                scoped_key = f"{base_key}:f{fam.id}"
                try:
                    ran = await _run_job_once_today(scoped_key, fn, bot, run_date=fam_today, **kw)
                    if ran and base_key not in executed_keys:
                        executed_keys.append(base_key)
                except Exception as e:
                    logger.warning("Family job failed for %s: %s", scoped_key, e)

    return executed_keys


async def run_missed_jobs_on_startup(bot: Bot, now: datetime.datetime | None = None) -> list[str]:
    current = now or local_now()
    today = current.date()
    executed: list[str] = []

    if (current.hour, current.minute) >= (3, 0):
        try:
            ran = await _run_job_once_today("daily_backup", _run_daily_backup_and_cleanup, run_date=today)
            if ran:
                executed.append("daily_backup")
        except Exception as e:
            logger.warning("Startup catch-up failed for daily_backup: %s", e)

    families = await crud.get_all_families()
    if families:
        utc_ref = (
            current.astimezone(datetime.timezone.utc)
            if current.tzinfo is not None
            else current.replace(tzinfo=BOT_TZ).astimezone(datetime.timezone.utc)
        )
        fam_ran = await run_family_notifications_tick(bot, now_utc=utc_ref, include_past_days=CATCHUP_PAST_DAYS)
        executed.extend(fam_ran)
    else:
        # Preserve deterministic catch-up behavior on empty DB (e.g., bootstrap / unit tests)
        schedule_plan = (
            ("meter_reminders", 15, 0, check_meter_reminders, (bot,), {"today": today}),
            ("lease_expirations", 15, 0, check_lease_expirations, (bot,), {"today": today}),
            ("meter_verifications", 15, 0, check_meter_verifications, (bot,), {"today": today}),
            ("rent_payment_reminders", 15, 0, check_rent_payment_reminders, (bot,), {"today": today}),
        )
        for job_key, hour, minute, fn, args, kwargs in schedule_plan:
            if (current.hour, current.minute) >= (hour, minute):
                try:
                    ran = await _run_job_once_today(job_key, fn, *args, run_date=today, **kwargs)
                    if ran:
                        executed.append(job_key)
                except Exception as e:
                    logger.warning("Startup catch-up failed for %s: %s", job_key, e)

    if executed:
        logger.info("Executed startup catch-up jobs: %s", ", ".join(executed))
    return executed


def setup_scheduler(bot: Bot) -> AsyncIOScheduler:
    refresh_version_info()
    scheduler = AsyncIOScheduler(timezone=BOT_TZ)
    # Per-family timezone & time ticker (checks every 15 minutes; idempotent via scheduler_runs)
    scheduler.add_job(
        run_family_notifications_tick,
        trigger="cron", minute="*/15", misfire_grace_time=900,
        kwargs={"bot": bot}, id="family_notifications_tick", replace_existing=True,
    )
    scheduler.add_job(
        run_daily_backup,
        trigger="cron", hour=3, minute=0, misfire_grace_time=3600,
        id="daily_backup", replace_existing=True,
    )
    return scheduler
