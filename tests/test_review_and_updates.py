"""Regression tests for code review fixes (HIGH/MEDIUM/LOW) and new product features."""

from __future__ import annotations

import asyncio
import datetime
import hashlib
import hmac
import io
import json
import os
import time
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlencode

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import text

import config
from database import crud, operations
import bot_handlers
from services import access, backup, calculations, notifications, scheduler
from webapp.auth import WebAppUser, validate_init_data
from webapp.routers import admin as admin_router
from webapp.routers import assistant as assistant_router
from webapp.routers import apartments as apt_router
from webapp.routers import families as fam_router
from webapp.routers import readings as read_router
from webapp.routers import tenants as ten_router
from webapp.schemas import (
    ApartmentCreateBody,
    ApartmentSettingsBody,
    AssistantAskBody,
    AssistantHistoryItem,
    ContractBody,
    ElectricityReadingBody,
    FamilyBody,
    FamilyInviteBody,
    FamilyOwnerBody,
    ExportBody,
    FamilyOwnerUpdateBody,
    HistoricalReadingsBody,
    HistoricalTariffsBody,
    HousingChargeSubmitBody,
    HousingServicesBody,
    TariffEntryUpdateBody,
    NotificationSettingsBody,
    MeterDeviceItemBody,
    MeterDevicesUpdateBody,
    MeterReplacementBody,
    MeterReplacementTariffEntry,
    ProfileUpdateBody,
    TenantCreateBody,
    TenantUpdateBody,
    WaterReadingBody,
)


class DummyBot:
    def __init__(self) -> None:
        self.sent: list[dict] = []
        self.photos: list[dict] = []
        self.documents: list[dict] = []

    async def send_message(self, **kwargs) -> None:
        self.sent.append(kwargs)

    async def send_photo(self, **kwargs) -> None:
        self.photos.append(kwargs)

    async def send_document(self, **kwargs) -> None:
        self.documents.append(kwargs)


class DummyUploadFile:
    def __init__(self, content: bytes, filename: str = "photo.jpg") -> None:
        self._buf = io.BytesIO(content)
        self.filename = filename

    async def read(self, size: int = -1) -> bytes:
        return self._buf.read(size)


def make_request(bot: DummyBot | None = None):
    return SimpleNamespace(
        headers={},
        app=SimpleNamespace(state=SimpleNamespace(bot=bot or DummyBot(), bg_tasks=None)),
    )


def _sign_init_data(payload: dict[str, str], token: str) -> str:
    check_string = "\n".join(f"{k}={v}" for k, v in sorted(payload.items()))
    secret = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
    digest = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
    full = dict(payload)
    full["hash"] = digest
    return urlencode(full)


@pytest.mark.asyncio
async def test_medium_15_sqlite_pragmas_enabled_in_tests(temp_db):
    async with crud.UnitOfWork() as s:
        fk = (await s.execute(text("PRAGMA foreign_keys"))).scalar()
        jm = (await s.execute(text("PRAGMA journal_mode"))).scalar()
        bt = (await s.execute(text("PRAGMA busy_timeout"))).scalar()
    assert fk == 1
    assert str(jm).lower() == "wal"
    assert int(bt) >= 1000


def test_low_01_rejects_future_init_data(monkeypatch):
    monkeypatch.setattr(config, "TELEGRAM_BOT_TOKEN", "999:SECRET")
    future = _sign_init_data(
        {"auth_date": str(int(time.time()) + 3600), "user": json.dumps({"id": 42})},
        "999:SECRET",
    )
    with pytest.raises(HTTPException) as exc:
        validate_init_data(future)
    assert exc.value.status_code == 401


def test_medium_03_strict_integer_bounds_reject_overflow_and_bools():
    with pytest.raises(ValidationError):
        WaterReadingBody(cold_water=10**20)
    with pytest.raises(ValidationError):
        WaterReadingBody(cold_water=True)  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        WaterReadingBody(cold_water=-1)
    with pytest.raises(ValidationError):
        TenantCreateBody(telegram_id=10**20, name="Bad")


@pytest.mark.asyncio
async def test_high_07_and_medium_02_idempotency_repeat_and_decrease(temp_db):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("1", fam.id, enabled_meters=["cold_water"])
    await operations.update_initial_readings_atomic(apt.id, {"cold_water": 100}, 100)
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    req = make_request()

    # First submission with submission_id
    r1 = await read_router.api_submit_water(
        apt.id, WaterReadingBody(cold_water=120, submission_id="sub-abc-1"), req, user=admin
    )
    assert r1["ok"] is True and r1["deduplicated"] is False

    # Exact retry returns deduplicated=True and does not duplicate rows
    r2 = await read_router.api_submit_water(
        apt.id, WaterReadingBody(cold_water=120, submission_id="sub-abc-1"), req, user=admin
    )
    assert r2["ok"] is True and r2["deduplicated"] is True
    assert await crud.get_readings_count(apt.id) == 1

    # Reusing same submission_id with different value -> HTTP 409
    with pytest.raises(HTTPException) as exc_conflict:
        await read_router.api_submit_water(
            apt.id, WaterReadingBody(cold_water=125, submission_id="sub-abc-1"), req, user=admin
        )
    assert exc_conflict.value.status_code == 409

    # Repeat in same month with higher value -> needs_confirm
    r_rep = await read_router.api_submit_water(
        apt.id, WaterReadingBody(cold_water=130, submission_id="sub-abc-2"), req, user=admin
    )
    assert r_rep["ok"] is False and r_rep["needs_confirm"] is True

    # Confirmed repeat saves cleanly
    r_rep_ok = await read_router.api_submit_water(
        apt.id, WaterReadingBody(cold_water=130, force=True, submission_id="sub-abc-2"), req, user=admin
    )
    assert r_rep_ok["ok"] is True and r_rep_ok["deduplicated"] is False
    assert await crud.get_readings_count(apt.id) == 2

    # Decreasing value without allow_decrease shows replacement + correction options for admin/landlord
    r_dec = await read_router.api_submit_water(
        apt.id, WaterReadingBody(cold_water=125, force=True, submission_id="sub-abc-3"), req, user=admin
    )
    assert r_dec["ok"] is False
    assert r_dec["rejected_decrease"] is True
    assert r_dec["can_open_meters"] is True
    assert r_dec["can_force_decrease"] is True
    assert r_dec["warning"] == (
        "Вы ввели значение меньше, чем уже зафиксировано.\n"
        "Если это корректировка ошибочно введённого значения, то нажмите «Сохранить».\n"
        "Если заменён счётчик, то перейдите в раздел «Недвижимость» -> «Настройки» "
        "и в разделе «Управление счётчиками» нажмите «Замена счётчика»."
    )

    # Confirming correction with allow_decrease=True saves the lower value for admin/landlord
    r_corr = await read_router.api_submit_water(
        apt.id,
        WaterReadingBody(cold_water=125, force=True, allow_decrease=True, submission_id="sub-abc-3"),
        req,
        user=admin,
    )
    assert r_corr["ok"] is True and r_corr["deduplicated"] is False
    latest_cw = await crud.get_latest_reading(apt.id, "cold_water")
    assert latest_cw is not None and latest_cw.value == 125
    logs = await crud.get_audit_logs(limit=5)
    assert any("(корректировка)" in (l.details or "") for l in logs)

    # Tenant CANNOT save a decreased reading even if crafting allow_decrease=True
    u_t, _ = await crud.get_or_create_user(399, name="Жилец", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")
    tenant = WebAppUser(telegram_id=399, role="tenant", family_id=fam.id, name="Жилец")
    r_ten_dec = await read_router.api_submit_water(
        apt.id,
        WaterReadingBody(cold_water=110, force=True, allow_decrease=True, submission_id="sub-ten-1"),
        req,
        user=tenant,
    )
    assert r_ten_dec["ok"] is False
    assert r_ten_dec["rejected_decrease"] is True
    assert r_ten_dec["can_open_meters"] is False
    assert r_ten_dec["can_force_decrease"] is False
    assert (await crud.get_latest_reading(apt.id, "cold_water")).value == 125


@pytest.mark.asyncio
async def test_high_02_meter_replacement_preserves_mid_month_consumption(temp_db, monkeypatch):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("12", fam.id, enabled_meters=["cold_water"])
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    req = make_request()

    await operations.update_initial_readings_atomic(apt.id, {"cold_water": 100}, 100)
    await crud.set_tariff(apt.id, "cold_water", Decimal("50"), datetime.date(2026, 1, 1), 100)
    await operations.save_meter_group_readings(
        apt.id, {"cold_water": 100}, 100, datetime.date(2026, 10, 31), "submit_water", "oct"
    )

    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 11, 15))
    monkeypatch.setattr(calculations, "local_today", lambda: datetime.date(2026, 11, 15))
    monkeypatch.setattr(apt_router, "local_today", lambda: datetime.date(2026, 11, 15))
    monkeypatch.setattr(read_router, "local_today", lambda: datetime.date(2026, 11, 15))

    # Replace meter: old reached 120 (+20), new starts at 5
    rep = await apt_router.api_replace_meter(
        apt.id,
        MeterReplacementBody(
            meter_type="cold_water",
            old_final_value=120,
            new_initial_value=5,
            new_serial_number="SN-999",
        ),
        user=admin,
    )
    assert rep["ok"] is True

    # Submit new meter reading 15 (+10) -> total month consumption MUST be 20 + 10 = 30 m3 (1500 rub)
    sub = await read_router.api_submit_water(
        apt.id, WaterReadingBody(cold_water=15, force=False), req, user=admin
    )
    assert sub["ok"] is True
    bill = await calculations.calculate_billing(apt.id, year=2026, month=11)
    assert bill.meters["cold_water"].consumption == 30
    assert bill.meters["cold_water"].cost == 1500
    assert bill.meters["cold_water"].replaced is True


@pytest.mark.asyncio
async def test_high_03_concurrent_cross_family_tenant_isolation(temp_db):
    fam_a = await crud.create_family("Family A")
    fam_b = await crud.create_family("Family B")
    apt_a = await crud.create_apartment("1", fam_a.id)
    apt_b = await crud.create_apartment("2", fam_b.id)
    await crud.get_or_create_user(201, name="Owner A", role="landlord", family_id=fam_a.id)
    await crud.get_or_create_user(202, name="Owner B", role="landlord", family_id=fam_b.id)

    u_a = WebAppUser(telegram_id=201, role="landlord", family_id=fam_a.id, name="Owner A")
    u_b = WebAppUser(telegram_id=202, role="landlord", family_id=fam_b.id, name="Owner B")
    req = make_request()

    results = await asyncio.gather(
        ten_router.api_add_tenant(
            apt_a.id, TenantCreateBody(telegram_id=777, name="T", force_no_contract=True), req, user=u_a
        ),
        ten_router.api_add_tenant(
            apt_b.id, TenantCreateBody(telegram_id=777, name="T", force_no_contract=True), req, user=u_b
        ),
        return_exceptions=True,
    )
    ok_count = sum(1 for r in results if isinstance(r, dict) and r.get("ok"))
    conflict_count = sum(1 for r in results if isinstance(r, HTTPException) and r.status_code == 409)
    assert ok_count == 1
    assert conflict_count == 1


@pytest.mark.asyncio
async def test_medium_01_tenant_cannot_see_tariffs_or_billing_money(temp_db):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("10", fam.id, enabled_meters=["cold_water", "t"])
    u_t, _ = await crud.get_or_create_user(301, name="Жилец", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")
    await operations.update_initial_readings_atomic(apt.id, {"cold_water": 100, "t": 500}, 100)
    await crud.set_tariff(apt.id, "cold_water", Decimal("45"), datetime.date(2026, 1, 1), 100)

    tenant = WebAppUser(telegram_id=301, role="tenant", family_id=fam.id, name="Жилец")
    detail = await apt_router.api_apartment_detail(apt.id, user=tenant)
    assert "tariffs" not in detail
    # Tenant Dashboard now mirrors owner Dashboard with ruble totals
    assert "water_total" in detail["billing"]
    assert "grand_total" in detail["billing"]
    assert "cost" in detail["billing"]["meters"]["cold_water"]

    # SEC-01: tenant sees both consumption and ruble costs in Dashboard and History
    hist = await read_router.api_history(apt.id, year=None, month=None, user=tenant)
    assert "grand_total" in hist["billing"]
    assert "water_total" in hist["billing"]
    assert "cost" in hist["billing"]["meters"]["cold_water"]

    with pytest.raises(HTTPException) as exc:
        await apt_router.api_tariff_history(apt.id, user=tenant)
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_admin_as_family_owner_and_notification_routing(temp_db):
    fam1 = await crud.create_family("Семья 1")
    fam2 = await crud.create_family("Семья 2")
    apt1 = await crud.create_apartment("101", fam1.id)
    apt2 = await crud.create_apartment("202", fam2.id)
    await crud.sync_admin_user(100)
    await crud.get_or_create_user(201, name="Владелец 1", role="landlord", family_id=fam1.id)
    await crud.get_or_create_user(202, name="Владелец 2", role="landlord", family_id=fam2.id)

    # By default admin (100) does NOT receive notifications for fam1 or fam2
    assert await access.get_notification_recipients(apt1.id) == [201]
    assert await access.get_notification_recipients(apt2.id) == [202]

    # Admin can be added as owner to fam1
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Администратор")
    res = await fam_router.api_add_family_owner(
        fam1.id, FamilyOwnerBody(telegram_id=100, name="Роман"), user=admin
    )
    assert res["ok"] is True
    assert set(await access.get_notification_recipients(apt1.id)) == {201, 100}
    assert await access.get_notification_recipients(apt2.id) == [202]

    # Removing admin from fam1 detaches FamilyOwner link without deleting admin User
    await fam_router.api_delete_family_owner(fam1.id, 100, user=admin)
    assert await access.get_notification_recipients(apt1.id) == [201]
    assert await crud.get_user_by_telegram_id(100) is not None


@pytest.mark.asyncio
async def test_high_04_delete_contract_options_and_future_start_access(temp_db, monkeypatch):
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 11, 25))
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("5", fam.id)
    await crud.update_apartment(
        apt.id,
        agreement_no="77",
        agreement_date_start=datetime.date(2026, 12, 1),  # future start
        agreement_date_finish=datetime.date(2027, 12, 1),
    )
    u_t, _ = await crud.get_or_create_user(305, name="Арендатор", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    # Tenant has access regardless of future agreement_date_start
    assert await access.user_can_access_apartment(305, apt.id) is True

    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    req = make_request()

    # Option 1: delete contract only -> tenant remains linked and keeps access
    await ten_router.api_delete_contract(apt.id, request=req, unlink_tenants=False, user=admin)
    assert await access.user_can_access_apartment(305, apt.id) is True

    # Option 2: delete contract AND unlink tenants -> tenant removed
    await ten_router.api_delete_contract(apt.id, request=req, unlink_tenants=True, user=admin)
    assert await crud.get_user_by_telegram_id(305) is None


@pytest.mark.asyncio
async def test_meter_verification_reminders_and_lease_expiration_text(temp_db):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("371", fam.id, enabled_meters=["cold_water"])
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    await crud.update_apartment(
        apt.id,
        agreement_no="123",
        agreement_date_start=datetime.date(2025, 11, 25),
        agreement_date_finish=datetime.date(2026, 11, 25),
    )

    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    await apt_router.api_update_meter_devices(
        apt.id,
        MeterDevicesUpdateBody(
            items=[
                MeterDeviceItemBody(
                    meter_type="cold_water",
                    serial_number="CW-001",
                    verification_due_date="25.05.2027",
                    notify_intervals=["6m", "3m", "1m", "1w"],
                )
            ]
        ),
        user=admin,
    )

    bot = DummyBot()
    # Exactly 6 months before 2027-05-25 is 2026-11-25
    await scheduler.check_meter_verifications(bot, today=datetime.date(2026, 11, 25))
    assert len(bot.sent) == 1
    assert bot.sent[0]["chat_id"] == 201
    assert "через полгода" in bot.sent[0]["text"]
    assert "CW-001" in bot.sent[0]["text"]

    # Lease expiration exact text on end day
    bot2 = DummyBot()
    await scheduler.check_lease_expirations(bot2, today=datetime.date(2026, 11, 25))
    assert len(bot2.sent) == 1
    assert "заканчивается сегодня" in bot2.sent[0]["text"]
    assert "доступ к боту у нанимателя будет прекращён" in bot2.sent[0]["text"]


@pytest.mark.asyncio
async def test_backup_skip_if_unchanged_and_60_day_retention(temp_db, tmp_path, monkeypatch):
    bdir = tmp_path / "backups"
    bdir.mkdir()
    monkeypatch.setattr(config, "DATABASE_URL", f"sqlite+aiosqlite:///{temp_db}")
    monkeypatch.setattr(config, "BACKUP_DIR", bdir)
    monkeypatch.setattr(config, "BACKUP_RETENTION_DAYS", 60)

    p1 = await backup.create_backup(skip_if_unchanged=True)
    assert p1 is not None and p1.exists()

    # Without DB changes, second backup is skipped
    p2 = await backup.create_backup(skip_if_unchanged=True)
    assert p2 is None

    # Create an old backup (65 days ago) and touch DB -> new backup created & old one rotated
    old_b = bdir / "utility_meter_backup_20260101_000000_old123.db"
    old_b.write_bytes(b"old")
    old_t = time.time() - 65 * 86400
    os.utime(old_b, (old_t, old_t))

    await crud.create_family("Updated Family")
    p3 = await backup.create_backup(skip_if_unchanged=True)
    assert p3 is not None and p3.exists()
    assert not old_b.exists()


@pytest.mark.asyncio
async def test_medium_04_05_14_and_low_04_05_validations(temp_db):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("1", fam.id, property_type="house", enabled_meters=["cold_water", "irrigation"])
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    bot = DummyBot()
    req = make_request(bot)

    # MEDIUM-14: after_cold without cold_water is rejected
    with pytest.raises(HTTPException) as exc_irr:
        await apt_router.api_create_apartment(
            ApartmentCreateBody(
                number="Дом 2",
                property_type="house",
                enabled_meters=["irrigation", "t"],
                irrigation_mode="after_cold",
            ),
            user=admin,
        )
    assert exc_irr.value.status_code == 400

    # MEDIUM-04: invalid history period returns 400 instead of 500
    with pytest.raises(HTTPException) as exc_h1:
        await read_router.api_history(apt.id, year=9999, month=12, user=admin)
    assert exc_h1.value.status_code == 400
    with pytest.raises(HTTPException) as exc_h2:
        await read_router.api_history(apt.id, year=2026, month=None, user=admin)
    assert exc_h2.value.status_code == 400

    # MEDIUM-05: fake image rejected; real JPEG forwarded without saving to PHOTOS_DIR
    fake = DummyUploadFile(b"not an image", "evil.jpg")
    with pytest.raises(HTTPException) as exc_img:
        await read_router.api_upload_photo(apt.id, req, file=fake, comment="", user=admin)
    assert exc_img.value.status_code == 400

    # LOW-05: renaming nonexistent family returns 404
    with pytest.raises(HTTPException) as exc_fam:
        await fam_router.api_rename_family(999999, FamilyBody(name="Ghost"), user=admin)
    assert exc_fam.value.status_code == 404

    # LOW-04: future month reading does not satisfy current month check
    await operations.save_meter_group_readings(
        apt.id, {"cold_water": 50}, 100, datetime.date(2026, 12, 5), "submit_water", "dec"
    )
    assert await crud.has_readings_this_month(apt.id, ["cold_water"], today=datetime.date(2026, 11, 25)) is False


@pytest.mark.asyncio
async def test_people_section_tenants_edit_and_overdue_indicator(temp_db, monkeypatch):
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 11, 26))
    fam = await crud.create_family("Семья")
    apt = await crud.create_apartment("77", fam.id, enabled_meters=["cold_water"])
    await crud.update_apartment(apt.id, water_submission_day=25)
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    u_t, _ = await crud.get_or_create_user(301, name="Иван", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    landlord = WebAppUser(telegram_id=201, role="landlord", family_id=fam.id, name="Владелец")
    me = await apt_router.api_me(user=landlord)
    assert me["apartments"][0]["has_overdue_meters"] is True

    people = await fam_router.api_families(user=landlord)
    assert len(people["tenants"]) == 1
    assert people["tenants"][0]["telegram_id"] == 301

    upd = await ten_router.api_update_tenant(
        301, TenantUpdateBody(name="Иван Петров"), user=landlord
    )
    assert upd["name"] == "Иван Петров"
    assert "phone" not in upd


@pytest.mark.asyncio
async def test_minor_update_unified_electricity_device_partial_settings_and_batch_replace(temp_db, monkeypatch):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment(
        "42",
        fam.id,
        property_type="house",
        enabled_meters=["cold_water", "hot_water", "t1", "t2", "t3"],
    )
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")

    # 1. Partial settings update preserves previously saved submission days
    await apt_router.api_update_settings(
        apt.id,
        ApartmentSettingsBody(water_submission_day=20, electricity_submission_day=25),
        user=admin,
    )
    await apt_router.api_update_settings(
        apt.id,
        ApartmentSettingsBody(tariffs={"t1": "6", "t2": "3", "t3": "4"}),
        user=admin,
    )
    reloaded = await crud.get_apartment(apt.id)
    assert reloaded.water_submission_day == 20
    assert reloaded.electricity_submission_day == 25

    # 2. T1/T2/T3 collapse into one physical electricity meter device ("t")
    meters_resp = await apt_router.api_get_meter_devices(apt.id, user=admin)
    dev_types = [d["meter_type"] for d in meters_resp["devices"]]
    assert dev_types == ["cold_water", "hot_water", "t"]

    # Save serial & verification date for unified electricity device ("t")
    await apt_router.api_update_meter_devices(
        apt.id,
        MeterDevicesUpdateBody(
            items=[
                MeterDeviceItemBody(
                    meter_type="t",
                    serial_number="EL-777",
                    verification_due_date="25.02.2027",
                    notify_intervals=["3m"],
                )
            ]
        ),
        user=admin,
    )
    bot = DummyBot()
    await scheduler.check_meter_verifications(bot, today=datetime.date(2026, 11, 25))
    assert len(bot.sent) == 1
    assert "Электрический счётчик" in bot.sent[0]["text"]
    assert "EL-777" in bot.sent[0]["text"]

    # 3. Multi-tariff electricity meter replacement preserves T1/T2/T3 residuals
    await operations.update_initial_readings_atomic(apt.id, {"t1": 100, "t2": 200, "t3": 300}, 100)
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 11, 20))
    monkeypatch.setattr(calculations, "local_today", lambda: datetime.date(2026, 11, 20))
    monkeypatch.setattr(apt_router, "local_today", lambda: datetime.date(2026, 11, 20))
    monkeypatch.setattr(read_router, "local_today", lambda: datetime.date(2026, 11, 20))

    rep = await apt_router.api_replace_meter(
        apt.id,
        MeterReplacementBody(
            meter_type="t",
            tariff_entries=[
                MeterReplacementTariffEntry(meter_type="t1", old_final_value=110, new_initial_value=0),
                MeterReplacementTariffEntry(meter_type="t2", old_final_value=220, new_initial_value=0),
                MeterReplacementTariffEntry(meter_type="t3", old_final_value=305, new_initial_value=0),
            ],
            new_serial_number="EL-888",
        ),
        user=admin,
    )
    assert rep["ok"] is True
    bill = await calculations.calculate_billing(apt.id, year=2026, month=11)
    assert bill.meters["t1"].consumption == 10
    assert bill.meters["t2"].consumption == 20
    assert bill.meters["t3"].consumption == 5
    assert bill.electricity_consumption_total == 35



@pytest.mark.asyncio
async def test_medium_09_startup_catchup_runs_once_without_kwarg_collision(temp_db, tmp_path, monkeypatch):
    bdir = tmp_path / "backups_catchup"
    bdir.mkdir()
    monkeypatch.setattr(config, "DATABASE_URL", f"sqlite+aiosqlite:///{temp_db}")
    monkeypatch.setattr(config, "BACKUP_DIR", bdir)

    bot = DummyBot()
    now_after_15 = datetime.datetime(2026, 11, 25, 16, 35, tzinfo=config.BOT_TZ)
    executed1 = await scheduler.run_missed_jobs_on_startup(bot, now=now_after_15)
    assert set(executed1) == {"daily_backup", "meter_reminders", "lease_expirations", "meter_verifications", "rent_payment_reminders"}

    # Second startup on the same day must not duplicate jobs
    executed2 = await scheduler.run_missed_jobs_on_startup(bot, now=now_after_15)
    assert executed2 == []


@pytest.mark.asyncio
async def test_contract_over_one_year_warning(temp_db):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("101", fam.id)
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")

    # 11 months -> no warning
    r11 = await ten_router.api_update_contract(
        apt.id,
        ContractBody(agreement_no="1", agreement_date_start="01.01.2026", agreement_date_finish="01.12.2026"),
        user=admin,
    )
    assert r11["ok"] is True
    assert "long_term_warning" not in r11

    # Exactly 1 year (12 months) -> no warning
    r12 = await ten_router.api_update_contract(
        apt.id,
        ContractBody(agreement_no="2", agreement_date_start="01.01.2026", agreement_date_finish="01.01.2027"),
        user=admin,
    )
    assert r12["ok"] is True
    assert "long_term_warning" not in r12

    # More than 1 year -> warning returned with Rosreestr notice
    r13 = await ten_router.api_update_contract(
        apt.id,
        ContractBody(agreement_no="3", agreement_date_start="01.01.2026", agreement_date_finish="02.01.2027"),
        user=admin,
    )
    assert r13["ok"] is True
    assert "long_term_warning" in r13
    assert "Росреестре" in r13["long_term_warning"]
    assert "не более 11 месяцев" in r13["long_term_warning"]

    # Leap-year boundary: 29/02/2024 -> 28/02/2025 is 1 year (no warning), 01/03/2025 is > 1 year
    assert ten_router.is_contract_over_one_year(datetime.date(2024, 2, 29), datetime.date(2025, 2, 28)) is False
    assert ten_router.is_contract_over_one_year(datetime.date(2024, 2, 29), datetime.date(2025, 3, 1)) is True


def test_about_app_keyboard_and_clickable_links():
    kb = notifications.webapp_open_kb("📱 Открыть Mini App", include_about=True)
    assert len(kb.inline_keyboard) == 2
    assert kb.inline_keyboard[0][0].text == "📱 Открыть Mini App"
    assert kb.inline_keyboard[1][0].text == "ℹ️ О приложении"
    assert kb.inline_keyboard[1][0].callback_data == "about_app"

    text = bot_handlers.build_about_text(
        repository="https://github.com/roman/utility-meter-bot",
        tg_username="@roman_dev",
    )
    assert '<a href="https://github.com/roman/utility-meter-bot">https://github.com/roman/utility-meter-bot</a>' in text
    assert '<a href="https://t.me/roman_dev">@roman_dev</a>' in text
    assert "открытым исходным кодом" in text
    assert "UX/UI" in text


@pytest.mark.asyncio
async def test_api_me_exposes_app_info_from_config(temp_db, monkeypatch):
    monkeypatch.setattr(config, "REPOSITORY", "https://github.com/example/umb")
    monkeypatch.setattr(config, "TG_USERNAME", "@example_admin")
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    me = await apt_router.api_me(user=admin)
    assert me["app_info"]["repository"] == "https://github.com/example/umb"
    assert me["app_info"]["tg_username"] == "@example_admin"


@pytest.mark.asyncio
async def test_landlord_management_and_family_scoped_backup_isolation(temp_db, tmp_path, monkeypatch):
    import sqlite3 as _sqlite3

    exp_dir = tmp_path / "exports"
    exp_dir.mkdir()
    monkeypatch.setattr(config, "DATABASE_URL", f"sqlite+aiosqlite:///{temp_db}")
    monkeypatch.setattr(config, "EXPORT_DIR", exp_dir)

    fam_a = await crud.create_family("Семья Альфа")
    fam_b = await crud.create_family("Семья Бета СЕКРЕТ")
    apt_a = await crud.create_apartment("101", fam_a.id, enabled_meters=["cold_water"])
    apt_b = await crud.create_apartment("999_SECRET_APT", fam_b.id, enabled_meters=["cold_water"])

    await crud.get_or_create_user(201, name="Владелец А", role="landlord", family_id=fam_a.id)
    await crud.get_or_create_user(202, name="Владелец Б СЕКРЕТ", role="landlord", family_id=fam_b.id)
    u_ta, _ = await crud.get_or_create_user(301, name="Жилец А", role="tenant", family_id=fam_a.id)
    u_tb, _ = await crud.get_or_create_user(302, name="Жилец Б СЕКРЕТ", role="tenant", family_id=fam_b.id)
    await crud.link_user_to_apartment(apt_a.id, u_ta.id, role="tenant")
    await crud.link_user_to_apartment(apt_b.id, u_tb.id, role="tenant")

    await operations.save_meter_group_readings(
        apt_a.id, {"cold_water": 111}, 201, datetime.date(2026, 11, 20), "submit_water", "Alpha reading"
    )
    await operations.save_meter_group_readings(
        apt_b.id, {"cold_water": 999}, 202, datetime.date(2026, 11, 20), "submit_water", "Beta SECRET reading"
    )

    landlord_a = WebAppUser(telegram_id=201, role="landlord", family_id=fam_a.id, name="Владелец А")
    tenant_a = WebAppUser(telegram_id=301, role="tenant", family_id=fam_a.id, name="Жилец А")

    # Tenant is still blocked from all /api/admin/* endpoints
    with pytest.raises(HTTPException) as exc_tu:
        await admin_router.api_admin_users(user=tenant_a)
    assert exc_tu.value.status_code == 403
    with pytest.raises(HTTPException) as exc_tb:
        await admin_router.api_admin_backup(make_request(), user=tenant_a)
    assert exc_tb.value.status_code == 403

    # Landlord sees ONLY their family's users and audit logs
    users_res = await admin_router.api_admin_users(user=landlord_a)
    user_ids = {u["telegram_id"] for u in users_res["users"]}
    assert user_ids == {201, 301}

    audit_res = await admin_router.api_admin_audit(user=landlord_a)
    assert all(l["user_telegram_id"] in {201, 301} for l in audit_res["logs"])
    assert not any("Beta SECRET" in (l["details"] or "") for l in audit_res["logs"])

    # Family backup SQLite file contains ONLY Family A data and ZERO bytes from Family B
    fam_db_path = await backup.create_family_backup(fam_a.id)
    try:
        assert fam_db_path.exists()
        raw_bytes = fam_db_path.read_bytes()
        assert b"999_SECRET_APT" not in raw_bytes
        assert b"Beta SECRET" not in raw_bytes

        conn = _sqlite3.connect(str(fam_db_path))
        try:
            fams = conn.execute("SELECT id, name FROM families").fetchall()
            apts = conn.execute("SELECT id, number FROM apartments").fetchall()
            users = conn.execute("SELECT telegram_id FROM users").fetchall()
            readings = conn.execute("SELECT value FROM meter_readings").fetchall()
            fk_issues = conn.execute("PRAGMA foreign_key_check").fetchall()
        finally:
            conn.close()

        assert fams == [(fam_a.id, "Семья Альфа")]
        assert apts == [(apt_a.id, "101")]
        assert {r[0] for r in users} == {201, 301}
        assert [r[0] for r in readings] == [111]
        assert fk_issues == []
    finally:
        fam_db_path.unlink(missing_ok=True)

    # Endpoint sends family backup and cleans up temp file afterwards
    bot = DummyBot()
    req = make_request(bot)
    res = await admin_router.api_admin_backup(req, user=landlord_a)
    assert res["ok"] is True
    assert res["scope"] == "family"
    assert len(bot.documents) == 1
    assert list(exp_dir.glob("*.db")) == []


@pytest.mark.asyncio
async def test_rent_payment_day_and_reminders_validation_and_scheduler(temp_db, monkeypatch):
    fam = await crud.create_family("Семья")
    apt = await crud.create_apartment("371", fam.id)
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    u_t, _ = await crud.get_or_create_user(301, name="Наниматель", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")

    # Validation: enabling reminder without payment day -> 400
    with pytest.raises(HTTPException) as exc_noday:
        await ten_router.api_update_contract(
            apt.id,
            ContractBody(
                agreement_no="10",
                rent_payment_day=None,
                rent_reminder_enabled=True,
                rent_reminder_mode="on_day",
            ),
            user=admin,
        )
    assert exc_noday.value.status_code == 400

    # Validation: after_days out of 1..20 -> 400
    with pytest.raises(HTTPException) as exc_rng:
        await ten_router.api_update_contract(
            apt.id,
            ContractBody(
                agreement_no="10",
                rent_payment_day=10,
                rent_reminder_enabled=True,
                rent_reminder_mode="after_days",
                rent_reminder_days_after=25,
            ),
            user=admin,
        )
    assert exc_rng.value.status_code == 400

    # 1) Mode: day_before (payment day = 1, check on Nov 30 -> reminds tenant & landlord about Dec 1)
    await ten_router.api_update_contract(
        apt.id,
        ContractBody(
            agreement_no="10",
            agreement_date_start="01.11.2026",
            agreement_date_finish="01.10.2027",
            rent_payment_day=1,
            rent_reminder_enabled=True,
            rent_reminder_mode="day_before",
        ),
        user=admin,
    )
    bot1 = DummyBot()
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 11, 30))
    await scheduler.check_rent_payment_reminders(bot1, today=datetime.date(2026, 11, 30))
    assert {m["chat_id"] for m in bot1.sent} == {301, 201}
    assert "01.12.2026" in bot1.sent[0]["text"]
    assert "Квартиры №371" in bot1.sent[0]["text"]

    # 2) Mode: on_day (payment day = 31, short month Feb 2026 -> fires on Feb 28 for tenant & landlord)
    await ten_router.api_update_contract(
        apt.id,
        ContractBody(
            agreement_no="10",
            agreement_date_start="01.01.2026",
            agreement_date_finish="01.12.2026",
            rent_payment_day=31,
            rent_reminder_enabled=True,
            rent_reminder_mode="on_day",
        ),
        user=admin,
    )
    bot2 = DummyBot()
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 2, 28))
    await scheduler.check_rent_payment_reminders(bot2, today=datetime.date(2026, 2, 28))
    assert {m["chat_id"] for m in bot2.sent} == {301, 201}
    assert "28.02.2026" in bot2.sent[0]["text"]

    # 3) Mode: after_days (payment day = 28, after 5 days -> fires on Dec 3 for BOTH tenant AND landlord)
    await ten_router.api_update_contract(
        apt.id,
        ContractBody(
            agreement_no="10",
            agreement_date_start="01.11.2026",
            agreement_date_finish="01.10.2027",
            rent_payment_day=28,
            rent_reminder_enabled=True,
            rent_reminder_mode="after_days",
            rent_reminder_days_after=5,
        ),
        user=admin,
    )
    bot3 = DummyBot()
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 12, 3))
    await scheduler.check_rent_payment_reminders(bot3, today=datetime.date(2026, 12, 3))
    assert {m["chat_id"] for m in bot3.sent} == {301, 201}
    assert "ежемесячную плату за наём" in bot3.sent[0]["text"]
    assert "Квартиры №371" in bot3.sent[0]["text"]
    assert "28.11.2026" in bot3.sent[0]["text"]

    # Does NOT fire on non-matching day
    bot4 = DummyBot()
    await scheduler.check_rent_payment_reminders(bot4, today=datetime.date(2026, 12, 2))
    assert bot4.sent == []

    # Deleting contract resets payment day and reminder settings
    await ten_router.api_delete_contract(apt.id, request=make_request(), unlink_tenants=False, user=admin)
    reloaded = await crud.get_apartment(apt.id)
    assert reloaded.rent_payment_day is None
    assert reloaded.rent_reminder_enabled is False
    assert reloaded.rent_reminder_mode is None
    assert reloaded.rent_reminder_days_after is None


@pytest.mark.asyncio
async def test_scoped_names_for_admin_landlord_and_tenant(temp_db, tmp_path, monkeypatch):
    from database.session import _run_sqlite_migrations
    from sqlalchemy.ext.asyncio import create_async_engine

    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Администратор")
    await crud.sync_admin_user(100)

    # Admin creates family, adds landlord and apartment, landlord adds tenant
    fam_res = await fam_router.api_create_family(FamilyBody(name="Семья от Админа"), user=admin)
    fam_id = fam_res["id"]
    await fam_router.api_add_family_owner(
        fam_id, FamilyOwnerBody(telegram_id=201, name="Владелец от Админа"), user=admin
    )
    apt = await crud.create_apartment("75", fam_id)

    landlord = WebAppUser(telegram_id=201, role="landlord", family_id=fam_id, name="Владелец от Админа")
    req = make_request()
    await ten_router.api_add_tenant(
        apt.id,
        TenantCreateBody(telegram_id=301, name="Наниматель от Владельца", force_no_contract=True),
        req,
        user=landlord,
    )
    tenant = WebAppUser(telegram_id=301, role="tenant", family_id=fam_id, name="Наниматель от Владельца")

    # 1. Landlord renames their OWN name and THEIR family's name
    await apt_router.api_update_own_profile(ProfileUpdateBody(name="Иван (своё имя)"), user=landlord)
    await fam_router.api_rename_family(fam_id, FamilyBody(name="Моя Семья"), user=landlord)

    # 2. Tenant renames their OWN name
    await apt_router.api_update_own_profile(ProfileUpdateBody(name="Сергей (своё имя)"), user=tenant)

    # 3. Admin gives their own label to the tenant
    upd_adm_t = await ten_router.api_update_tenant(
        301, TenantUpdateBody(name="Жилец 75 (от Админа)"), user=admin
    )
    assert upd_adm_t["name"] == "Жилец 75 (от Админа)"

    # Verify Admin's view: Admin sees ONLY the names Admin gave!
    adm_fams = await fam_router.api_families(user=admin)
    assert adm_fams["families"][0]["name"] == "Семья от Админа"
    assert adm_fams["families"][0]["owners"][0]["name"] == "Владелец от Админа"
    assert adm_fams["tenants"][0]["name"] == "Жилец 75 (от Админа)"

    adm_detail = await apt_router.api_apartment_detail(apt.id, user=admin)
    assert adm_detail["tenants"][0]["name"] == "Жилец 75 (от Админа)"

    adm_users = await admin_router.api_admin_users(user=admin)
    adm_map = {u["telegram_id"]: u["name"] for u in adm_users["users"]}
    assert adm_map[201] == "Владелец от Админа"
    assert adm_map[301] == "Жилец 75 (от Админа)"

    # Verify Landlord's view: Landlord sees own name, own family name, and Landlord's name for tenant!
    ll_fams = await fam_router.api_families(user=landlord)
    assert ll_fams["families"][0]["name"] == "Моя Семья"
    assert ll_fams["families"][0]["owners"][0]["name"] == "Иван (своё имя)"
    assert ll_fams["tenants"][0]["name"] == "Наниматель от Владельца"

    ll_detail = await apt_router.api_apartment_detail(apt.id, user=landlord)
    assert ll_detail["tenants"][0]["name"] == "Наниматель от Владельца"

    ll_users = await admin_router.api_admin_users(user=landlord)
    ll_map = {u["telegram_id"]: u["name"] for u in ll_users["users"]}
    assert ll_map[201] == "Иван (своё имя)"
    assert ll_map[301] == "Наниматель от Владельца"

    # Verify Tenant's own profile name is preserved
    db_t = await crud.get_user_by_telegram_id(301)
    assert db_t is not None and db_t.name == "Сергей (своё имя)"

    # 4. Admin renames family & owner later -> Landlord's custom names stay untouched!
    await fam_router.api_rename_family(fam_id, FamilyBody(name="Семья VIP (Админ)"), user=admin)
    await fam_router.api_update_family_owner(
        fam_id, 201, FamilyOwnerUpdateBody(name="Иван VIP (Админ)"), user=admin
    )
    assert (await fam_router.api_families(user=admin))["families"][0]["name"] == "Семья VIP (Админ)"
    assert (await fam_router.api_families(user=admin))["families"][0]["owners"][0]["name"] == "Иван VIP (Админ)"
    assert (await fam_router.api_families(user=landlord))["families"][0]["name"] == "Моя Семья"
    assert (await fam_router.api_families(user=landlord))["families"][0]["owners"][0]["name"] == "Иван (своё имя)"

    # 5. Landlord renames tenant -> Admin's label and Tenant's own name stay untouched!
    upd_ll_t = await ten_router.api_update_tenant(
        301, TenantUpdateBody(name="Сергей кв.75 (Владелец)"), user=landlord
    )
    assert upd_ll_t["name"] == "Сергей кв.75 (Владелец)"
    assert (await fam_router.api_families(user=landlord))["tenants"][0]["name"] == "Сергей кв.75 (Владелец)"
    assert (await fam_router.api_families(user=admin))["tenants"][0]["name"] == "Жилец 75 (от Админа)"
    assert (await crud.get_user_by_telegram_id(301)).name == "Сергей (своё имя)"

    # 6. Photo forwarding caption shows per-recipient name (admin sees admin_name, landlord sees landlord_name)
    await fam_router.api_add_family_owner(
        fam_id, FamilyOwnerBody(telegram_id=100, name="Администратор"), user=admin
    )
    photo_bot = DummyBot()
    sent = await notifications.forward_meter_photo_file(
        bot=photo_bot,
        apt_id=apt.id,
        filepath=None,
        sender_tg_id=301,
        sender_name="Сергей (своё имя)",
        comment="ХВС",
        photo_file_id="FILE_ID_1",
    )
    assert sent == 2
    by_uid = {p["chat_id"]: p["caption"] for p in photo_bot.photos}
    assert "Жилец 75 (от Админа)" in by_uid[100]
    assert "Сергей кв.75 (Владелец)" in by_uid[201]

    # 7. Family backup does not leak admin_name aliases
    exp_dir = tmp_path / "exp_names"
    exp_dir.mkdir()
    monkeypatch.setattr(config, "DATABASE_URL", f"sqlite+aiosqlite:///{temp_db}")
    monkeypatch.setattr(config, "EXPORT_DIR", exp_dir)
    fam_db = await backup.create_family_backup(fam_id)
    try:
        raw = fam_db.read_bytes()
        assert "Семья VIP (Админ)".encode("utf-8") not in raw
        assert "Иван VIP (Админ)".encode("utf-8") not in raw
        assert "Жилец 75 (от Админа)".encode("utf-8") not in raw
    finally:
        fam_db.unlink(missing_ok=True)

    # 8. Legacy DB migration backfills families.admin_name, users.admin_name, users.landlord_name
    leg_db = tmp_path / "legacy_names.db"
    eng = create_async_engine(f"sqlite+aiosqlite:///{leg_db}", future=True)
    async with eng.begin() as conn:
        await conn.execute(text("CREATE TABLE families (id INTEGER PRIMARY KEY, name VARCHAR(120) NOT NULL)"))
        await conn.execute(text("CREATE TABLE users (id INTEGER PRIMARY KEY, telegram_id BIGINT NOT NULL, name VARCHAR(120), role VARCHAR(20) NOT NULL)"))
        await conn.execute(text("INSERT INTO families VALUES (1, 'Старая семья')"))
        await conn.execute(text("INSERT INTO users VALUES (1, 201, 'Старый владелец', 'landlord')"))
        await conn.execute(text("INSERT INTO users VALUES (2, 301, 'Старый жилец', 'tenant')"))
        await conn.run_sync(_run_sqlite_migrations)
        fam_row = (await conn.execute(text("SELECT name, admin_name FROM families WHERE id = 1"))).fetchone()
        u1_row = (await conn.execute(text("SELECT name, admin_name, landlord_name FROM users WHERE id = 1"))).fetchone()
        u2_row = (await conn.execute(text("SELECT name, admin_name, landlord_name FROM users WHERE id = 2"))).fetchone()
    await eng.dispose()
    assert fam_row == ("Старая семья", "Старая семья")
    assert u1_row == ("Старый владелец", "Старый владелец", None)
    assert u2_row == ("Старый жилец", "Старый жилец", "Старый жилец")


@pytest.mark.asyncio
async def test_landlord_creates_isolated_family_with_owner_and_notifies_admin(temp_db):
    await crud.sync_admin_user(100)
    fam1 = await crud.create_family("Семья 1")
    await crud.get_or_create_user(201, name="Владелец 1", role="landlord", family_id=fam1.id)
    landlord1 = WebAppUser(telegram_id=201, role="landlord", family_id=fam1.id, name="Владелец 1")

    bot = DummyBot()
    req = make_request(bot)

    # 1. Landlord 1 creates a new family + 1 new owner
    res = await fam_router.api_invite_family(
        FamilyInviteBody(
            family_name="Семья Друзей",
            owner_telegram_id=250,
            owner_name="Дмитрий",
        ),
        req,
        user=landlord1,
    )
    assert res["ok"] is True
    assert res["family_name"] == "Семья Друзей"
    assert res["owner_name"] == "Дмитрий"
    assert res["invite_text"] == (
        "Привет Дмитрий, приглашаю присоединиться к боту для управления недвижимостью "
        "(передавать показания счётчиков, следить за сроками поверки, отслеживать договоры найма, "
        "нанимателей и даты платежей, а так же многое другое). "
        "Ссылка на Телеграм бот - @TG_Utility_Meter_bot"
    )

    # 2. Admin receives notification with creator, new family name, new owner name and TG ID
    assert len(bot.sent) == 1
    assert bot.sent[0]["chat_id"] == 100
    adm_msg = bot.sent[0]["text"]
    assert "Владелец 1" in adm_msg
    assert "201" in adm_msg
    assert "Семья Друзей" in adm_msg
    assert "Дмитрий" in adm_msg
    assert "250" in adm_msg

    # 3. Duplicate Telegram ID (existing owner, creator, or admin) returns 409 with exact message
    for dup_id in (250, 201, 100):
        with pytest.raises(HTTPException) as exc_dup:
            await fam_router.api_invite_family(
                FamilyInviteBody(
                    family_name="Дубль",
                    owner_telegram_id=dup_id,
                    owner_name="Кто-то",
                ),
                req,
                user=landlord1,
            )
        assert exc_dup.value.status_code == 409
        assert "Такой пользователь уже зарегистрирован" in exc_dup.value.detail

    # 4. Strict isolation: creator (landlord1) has NO access to the new family or its owner
    new_owner_db = await crud.get_user_by_telegram_id(250)
    assert new_owner_db is not None and new_owner_db.role == "landlord"
    new_fam_id = new_owner_db.family_id
    assert new_fam_id is not None and new_fam_id != fam1.id

    ll1_fams = await fam_router.api_families(user=landlord1)
    assert [f["id"] for f in ll1_fams["families"]] == [fam1.id]
    assert ll1_fams["can_invite_family"] is True

    ll1_users = await admin_router.api_admin_users(user=landlord1)
    assert 250 not in {u["telegram_id"] for u in ll1_users["users"]}

    assert await access.user_can_manage_family(201, new_fam_id) is False
    with pytest.raises(HTTPException) as exc_forb:
        await fam_router.api_rename_family(new_fam_id, FamilyBody(name="Хак"), user=landlord1)
    assert exc_forb.value.status_code == 403

    # 5. New owner CAN access and manage their own new family
    new_owner_user = WebAppUser(telegram_id=250, role="landlord", family_id=new_fam_id, name="Дмитрий")
    new_owner_fams = await fam_router.api_families(user=new_owner_user)
    assert len(new_owner_fams["families"]) == 1
    assert new_owner_fams["families"][0]["name"] == "Семья Друзей"
    assert [o["telegram_id"] for o in new_owner_fams["families"][0]["owners"]] == [250]

    # 6. Tenant cannot create a family
    u_t, _ = await crud.get_or_create_user(390, name="Жилец", role="tenant", family_id=fam1.id)
    tenant_user = WebAppUser(telegram_id=390, role="tenant", family_id=fam1.id, name="Жилец")
    with pytest.raises(HTTPException) as exc_t:
        await fam_router.api_invite_family(
            FamilyInviteBody(family_name="Т", owner_telegram_id=299, owner_name="Х"),
            req,
            user=tenant_user,
        )
    assert exc_t.value.status_code == 403

def test_ui_strings_and_removed_photo_storage_notice():
    import re as _re

    base_dir = Path(__file__).resolve().parent.parent
    app_js = (base_dir / "webapp" / "static" / "app.js").read_text(encoding="utf-8")
    style_css = (base_dir / "webapp" / "static" / "style.css").read_text(encoding="utf-8")

    assert "сохранено на сервере" not in app_js
    assert "Сохранить показания электроэнергии" in app_js
    assert "👤 Аренда" in app_js
    assert "👤 Сдан" not in app_js
    assert "🟡" in app_js
    assert "ХВС минус Полив" in app_js
    assert "ХВС − Полив" not in app_js
    assert 'ico: "👨‍👩‍👧‍👦", label: "Люди"' in app_js
    assert 'ico: "🌆", label: "Недвижимость"' in app_js
    assert "Зажмите и перетащите объект или нажмите ⇅" in app_js
    assert r"Удалить только договор\n(доступ нанимателя к боту сохранится)" in app_js
    assert "Удалить договор и открепить нанимателей" in app_js
    assert "Уведомить о поверке или замене счётчика" in app_js
    assert "Замена счётчика" in app_js
    assert "🔧 Управление счётчиками" in app_js
    assert "💧 Водомер холодной воды" in app_js
    assert "♨️ Водомер горячей воды" in app_js
    assert "⚡ Электрический счётчик" in app_js
    assert "🚰 Имеющиеся счётчики воды и газа" in app_js
    assert "📅 Дни подачи показаний" in app_js
    assert "💰 Тарифы" in app_js
    assert 'class="del-x">❌</span>' in app_js
    # No modal should have "Отмена" before primary action button
    assert not _re.findall(r'\[\s*\{\s*label:\s*"Отмена"', app_js)
    # Danger buttons are gray with red bold text
    assert ".btn-danger { background: var(--bg2); color: var(--danger);" in style_css
    assert "font-weight: 700;" in style_css
    assert "can_force_decrease" in app_js
    assert "allow_decrease" in app_js
    assert '<div class="mt-8 center"><button type="button" class="inline-link-btn" id="jump-to-meters-btn">' in app_js
    assert "LONG_TERM_CONTRACT_WARNING" in app_js
    assert "isContractOverOneYear" in app_js
    assert "Росреестре" in app_js
    assert "📏 Начальные<br>показания" in app_js
    assert "Объект сдаётся в аренду" in app_js
    assert 'id="c-rented"' in app_js
    assert 'id="c-has-contract"' in app_js
    assert 'id="rent-options-wrap"' in app_js
    assert 'id="rent-tenant-section"' in app_js
    assert 'id="rent-contract-section"' in app_js
    assert "align-items: center;" in style_css
    assert "ДД.ММ.ГГГГ" in app_js
    assert "ДД/ММ/ГГГГ" not in app_js
    assert "25.11.2026" in app_js
    assert "25/11/2026" not in app_js
    schemas_py = (base_dir / "webapp" / "schemas.py").read_text(encoding="utf-8")
    assert "ДД.ММ.ГГГГ" in schemas_py
    assert "ДД/ММ/ГГГГ" not in schemas_py
    # Dirty-state save buttons across modals (disabled initially and re-disabled on revert)
    assert 'id: "modal-save-meters"' in app_js
    assert "updateMetersDirty" in app_js
    assert 'id: "modal-replace-meter"' in app_js
    assert 'id: "modal-add-tenant"' in app_js
    assert 'id: "modal-add-owner"' in app_js
    assert 'id: "modal-create-fam"' in app_js
    assert 'id="btn-open-property-settings"' in app_js
    assert "🏠 Настройки объекта недвижимости" in app_js
    assert "function openPropertySettingsModal(" in app_js
    assert 'id: "modal-save-property-basic"' in app_js
    assert 'id="btn-admin-about"' in app_js
    assert 'id="btn-admin-help"' in app_js
    assert "📖 Как пользоваться приложением" in app_js
    assert "function getAppGuideTopics(" in app_js
    assert "function openAboutAppModal(" in app_js
    assert "function openAppGuideModal(" in app_js
    assert "Выгрузка базы данных" in app_js
    assert "Быстрая выгрузка в чат" not in app_js
    assert "📊 Excel ${esc(fullLabel)}" in app_js
    assert "📄 PDF ${esc(fullLabel)}" in app_js
    # Tariffs button appears before Property Settings button in Settings tab
    assert app_js.index('id="btn-open-tariffs"') < app_js.index('id="btn-open-property-settings"')
    # Delete contract button is disabled when no saved contract exists
    assert 'id="btn-del-contract" ${initialHasContract ? "" : "disabled"}' in app_js
    # Landlord shares admin bottom nav (no separate History tab; Management tab present)
    assert 'if (r === "landlord")' not in app_js
    # Rent payment day & reminder controls
    assert 'id="c-pay-day"' in app_js
    assert 'id="c-pay-rem-en"' in app_js
    assert "Напоминание нанимателю об оплате" in app_js
    assert "Напомнить за день" in app_js
    assert "Напомнить в день оплаты" in app_js
    assert "Установить день напоминания об оплате" in app_js
    assert 'id="c-pay-after-days"' in app_js
    assert "Дата ежемесячного платежа (число месяца)" in app_js
    assert "Дата ежемесячного платежа (число месяца, опционально)" not in app_js
    assert "приходят только владельцам внутри семьи." in app_js
    assert "владелец может подтвердить корректировку ошибочного ввода" in app_js
    assert "владелец может отредактировать любую сохранённую запись" in app_js
    assert "нанимателю и владельцу в ${notifAt}" in app_js
    assert "удалить нанимателя с прекращением доступа к боту" in app_js
    assert "укажите серийный номер счётчика, дату следующей поверки и выберите сроки уведомлений." in app_js
    assert "выберите заменяемый счётчик, введите конечное показание старого и начальное показание нового счётчика." in app_js
    assert "¡ Важно !" in app_js
    assert "не передаются в управляющую компанию или в компанию-поставщик энергетических ресурсов!" in app_js
    # New family + owner invite modal, copy box, clickable bot link, and guide without admin mention
    assert 'id="btn-invite-family"' in app_js
    assert 'id: "modal-invite-family"' in app_js
    assert "Скопируйте текст ниже и перешлите в Телеграм тому, кого вы только что добавили как владельца в новую семью" in app_js
    assert "TG_Utility_Meter_bot" in app_js
    assert "https://t.me/${cleanUser}" in app_js
    assert "➕ Создание новой семьи и владельца" in app_js
    guide_slice = app_js[app_js.index("function getAppGuideTopics()"):app_js.index("function buildAboutAppHtml()")]
    assert "админ" not in guide_slice.lower()
    # BUG-03 (10 MB), BUG-04 (no silent clear), BUG-05 (notifications + city timezones), BUG-08 (roundCostHalfUp)
    assert "до 10 МБ" in app_js
    assert "до 15 МБ" not in app_js
    assert 'id="btn-open-notifications"' in app_js
    assert "🔔 Настройка уведомлений" in app_js
    assert "Москва (UTC+3)" in app_js
    assert "Магнитогорск (UTC+5)" in app_js
    assert "Магадан (UTC+11)" in app_js
    assert "Петропавловск-Камчатский (UTC+12)" in app_js
    assert "function roundCostHalfUp(" in app_js
    assert "initial-clear-err" in app_js
    assert "tariff-clear-err" in app_js
    # AI assistant button in every section & chat modal
    assert "🤖 Спросить ИИ о работе приложения" in app_js
    assert "function mountAiHelpButton(" in app_js
    assert "function openAiAssistantModal(" in app_js
    assert "/api/assistant/ask" in app_js
    assert 'openModal("Помощник по приложению"' in app_js
    assert "🤖 Помощник по приложению" not in app_js
    assert "Спросить AI ассистента" in app_js
    assert "ai-modal-card" in app_js
    assert "ai-btn-compact" in app_js
    assert 'id: "ai_assistant"' in app_js
    assert "user-apt-count" in app_js
    assert 'state.user.role === "admin" && u.apartments_count !== undefined' in app_js
    # Statistics modal on Dashboard (single-month selector, units/rubles toggle, after_cold & totals)
    assert 'id="open-statistics"' in app_js
    assert "📈 Статистика" in app_js
    assert "function openStatistics(" in app_js
    assert "function statisticsRowsHtml(" in app_js
    assert "parsePeriodLabelYearMonth" in app_js
    assert "statsReqSeq" in app_js
    assert "billingCache" in app_js
    assert "📏 В единицах" in app_js
    assert "💰 В рублях" in app_js
    assert "stats-total-row" in app_js
    assert "stats-total-row" in style_css
    assert ".btn-wide" not in style_css
    # Statistics property picker, YoY / Yearly / All-time comparison, Tariff effective month/year & Historical readings
    assert 'id="stats-apt"' in app_js
    assert "📊 Сравнить с предыдущим периодом" in app_js
    assert "function openStatisticsCompareModal(" in app_js
    assert "📅 Год к году" in app_js
    assert "📆 За год" in app_js
    assert "📈 Все данные" in app_js
    assert 'id="t-eff-month"' in app_js
    assert 'id="t-eff-year"' in app_js
    assert "Начало действия тарифа" in app_js
    assert "➕ Внести тариф за прошлый период" in app_js
    assert 'id="btn-open-historical-readings"' in app_js
    assert "📜 История показаний" in app_js
    assert "function openHistoricalReadingsModal(" in app_js
    assert "Редактировать архивный тариф" in app_js
    assert "btn-toggle-edit-tariff-hist" in app_js
    assert "function openEditTariffEntryModal(" in app_js
    assert "edit-tariff-hist-btn" in app_js
    assert "del-tariff-hist-btn" in app_js
    assert 'id: "btn-back-tariff-hist"' in app_js
    assert 'label: "Назад"' in app_js
    assert 'aria-label="Редактировать">✏️</button>' in app_js
    assert 'aria-label="Удалить">🗑</button>' in app_js
    assert ">✏️ Редактировать</button>" not in app_js
    assert ">🗑 Удалить</button>" not in app_js
    assert ".tariff-hist-actions" in style_css
    # Housing services (Капремонт, вывоз мусора, УК), Dashboard & Statistics tweaks, Back buttons
    assert 'id="btn-open-housing-services"' in app_js
    assert "🏢 Капремонт, вывоз мусора, УК" in app_js
    assert "function openHousingServicesModal(" in app_js
    assert "Фиксированный тариф" in app_js
    assert "🏢 Капремонт, вывоз мусора, Управляющая компания" in app_js
    assert 'id="quick-water"' not in app_js
    assert 'id="quick-elec"' not in app_js
    assert 'id="quick-gas"' not in app_js
    assert "💰 Итого (предв.)" not in app_js
    assert '"🏢 УК"' not in app_js
    assert "hr-hs-" in app_js
    assert "Стоимость услуг за выбранный месяц" not in app_js
    assert "field-wide" in app_js
    assert ".field-wide" in style_css
    assert "function getFixedHousingServices(" in app_js
    assert "const nonFixedHousing = getNonFixedHousingServices(apt);" in app_js
    assert "clearHistoricalInputs();" in app_js
    assert "version_label" in app_js
    stats_fn = app_js[app_js.index("function statisticsRowsHtml("):app_js.index("function _extractResourceEntry(")]
    assert '"Фиксированный тариф"' not in stats_fn
    assert '"Подано"' not in stats_fn
    series_fn = app_js[app_js.index("function renderResourceSeriesHtml("):app_js.index("async function openStatisticsCompareModal(")]
    assert '"Фиксированный тариф"' not in series_fn
    assert 'subline = r.fixed ? "Фиксированный тариф" : "Подано"' not in series_fn
    yoy_fn = app_js[app_js.index("function renderYoYComparisonHtml("):app_js.index("function renderResourceSeriesHtml(")]
    assert 'state.user?.role === "tenant"' in yoy_fn
    assert "ℹ️ За ${esc(prevTitle)} показания не внесены.</div>" in yoy_fn
    nav_fn = app_js[app_js.index("function getNavItems()"):app_js.index("function renderNav()")]
    tenant_nav = nav_fn[nav_fn.index('if (r === "tenant")'):nav_fn.index("\n  return [")]
    assert '{ id: "history"' not in tenant_nav
    assert '{ id: "photo", ico: "📷", label: "Фото" }' in tenant_nav
    assert '{ id: "info", ico: "ℹ️", label: "Информация" }' in tenant_nav
    assert tenant_nav.index('id: "photo"') < tenant_nav.index('id: "info"')
    assert "function renderInfo(" in app_js
    assert 'id="btn-info-about"' in app_js
    assert 'id="btn-info-help"' in app_js
    tenant_guide = guide_slice[guide_slice.index('if (state.user?.role === "tenant")'):guide_slice.index("\n  return [")]
    assert 'id: "dashboard"' in tenant_guide
    assert 'id: "submit"' in tenant_guide
    assert 'id: "photo"' in tenant_guide
    assert 'id: "ai_assistant"' in tenant_guide
    for forbidden_id in ('id: "property"', 'id: "meters"', 'id: "rent"', 'id: "people"', 'id: "new_family"', 'id: "export"'):
        assert forbidden_id not in tenant_guide
    for forbidden_txt in ("Создание новой семьи", "Поверка и замена", "Выгрузка базы", "Резервные копии"):
        assert forbidden_txt not in tenant_guide
    assert "function ensureModalCloseButton(" in app_js
    assert 'closeBtn.id = "modal-close-x"' in app_js
    assert 'closeBtn.className = "modal-close-btn"' in app_js
    assert ".modal-close-btn {" in style_css
    assert ".modal-card #modal-title {" in style_css
    assert '{ id: "heating", label: "🌡 Теплофикация", plain: "Теплофикация", short: "Теплофикация" }' in app_js
    main_py = (base_dir / "main.py").read_text(encoding="utf-8")
    assert "timeout_keep_alive" in main_py
    assert "function isHtmlPayload(" in app_js
    assert "Временный сбой связи с сервером" in app_js
    assert "const canRetry = method === \"GET\";" in app_js
    for sec in ("dashboard", "submit", "history", "photo", "info", "apartments", "families", "admin"):
        assert f'mountAiHelpButton(root, "{sec}")' in app_js
    # Phone number inputs/masks removed everywhere from UI and schemas
    assert "phone" not in app_js.lower()
    assert "телефон" not in app_js.lower()
    assert "phone" not in schemas_py.lower()


@pytest.mark.asyncio
async def test_p1_01_audit_and_family_backup_strict_family_scope_isolation(temp_db, tmp_path, monkeypatch):
    import sqlite3 as _sqlite3

    exp_dir = tmp_path / "exp_p1_01"
    exp_dir.mkdir()
    monkeypatch.setattr(config, "DATABASE_URL", f"sqlite+aiosqlite:///{temp_db}")
    monkeypatch.setattr(config, "EXPORT_DIR", exp_dir)

    fam_a = await crud.create_family("Семья A")
    fam_b = await crud.create_family("Семья B")
    apt_a = await crud.create_apartment("101", fam_a.id, enabled_meters=["cold_water"])
    apt_b = await crud.create_apartment("202", fam_b.id, enabled_meters=["cold_water"])

    await crud.get_or_create_user(201, name="Владелец A", role="landlord", family_id=fam_a.id)
    await crud.get_or_create_user(202, name="Владелец B", role="landlord", family_id=fam_b.id)
    u_t, _ = await crud.get_or_create_user(555, name="Переезжающий", role="tenant", family_id=fam_a.id)
    await crud.link_user_to_apartment(apt_a.id, u_t.id, role="tenant")

    tenant_a = WebAppUser(telegram_id=555, role="tenant", family_id=fam_a.id, name="Переезжающий")
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    landlord_b = WebAppUser(telegram_id=202, role="landlord", family_id=fam_b.id, name="Владелец B")
    req = make_request()

    # Tenant submits reading in Family A
    await read_router.api_submit_water(apt_a.id, WaterReadingBody(cold_water=777), req, user=tenant_a)
    # Remove tenant from Family A and register the SAME Telegram ID in Family B
    await ten_router.api_remove_tenant(apt_a.id, 555, req, user=admin)
    await ten_router.api_add_tenant(
        apt_b.id, TenantCreateBody(telegram_id=555, name="Переезжающий B", force_no_contract=True), req, user=landlord_b
    )

    # Family B audit log MUST NOT contain Family A's reading event
    audit_b = await admin_router.api_admin_audit(user=landlord_b)
    assert not any("777" in (l["details"] or "") or "101" in (l["details"] or "") for l in audit_b["logs"])

    # Family B backup MUST NOT contain Family A's audit records or bytes
    bak_b = await backup.create_family_backup(fam_b.id)
    try:
        raw = bak_b.read_bytes()
        assert b"777" not in raw
        conn = _sqlite3.connect(str(bak_b))
        try:
            rows = conn.execute("SELECT details FROM audit_logs").fetchall()
        finally:
            conn.close()
        assert not any("101" in (r[0] or "") for r in rows)
    finally:
        bak_b.unlink(missing_ok=True)


@pytest.mark.asyncio
async def test_p1_02_revoked_admin_removed_from_family_owners_and_notifications(temp_db, monkeypatch):
    fam = await crud.create_family("Семья")
    apt = await crud.create_apartment("1", fam.id)
    await crud.sync_admin_user(100)
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)

    admin_old = WebAppUser(telegram_id=100, role="admin", family_id=None, name="OldAdmin")
    await fam_router.api_add_family_owner(fam.id, FamilyOwnerBody(telegram_id=100, name="OldAdmin"), user=admin_old)
    assert set(await access.get_notification_recipients(apt.id)) == {201, 100}

    # Rotate ADMIN_TELEGRAM_ID to 999
    monkeypatch.setattr(config, "ADMIN_TELEGRAM_ID", 999)
    await crud.sync_admin_user(999)

    assert await access.get_notification_recipients(apt.id) == [201]
    assert [o.telegram_id for o in await crud.get_family_owners(fam.id)] == [201]


@pytest.mark.asyncio
async def test_p1_03_toctou_revoked_access_blocked_inside_write_transaction(temp_db):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("1", fam.id, enabled_meters=["cold_water"])
    u_t, _ = await crud.get_or_create_user(310, name="Жилец", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    # Revoke tenant right before atomic write executes
    await operations.remove_tenant_from_apartment_atomic(apt.id, 310, actor_tg_id=100)
    with pytest.raises(PermissionError):
        await operations.submit_meter_group_atomic(
            apt.id, {"cold_water": 150}, 310, datetime.date(2026, 11, 20), "submit_water"
        )
    assert await crud.get_readings_count(apt.id) == 0


@pytest.mark.asyncio
async def test_p1_04_and_p1_05_replacement_init_locked_neighbor_bounds_and_enabled_initial(temp_db, monkeypatch):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("1", fam.id, enabled_meters=["cold_water"])
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    req = make_request()

    # P1-05: setting initial reading for disabled meter fails with 400
    from webapp.schemas import InitialReadingsBody, ReadingCorrectionBody
    with pytest.raises(HTTPException) as exc_dis:
        await apt_router.api_update_initial_readings(apt.id, InitialReadingsBody(hot_water=50), user=admin)
    assert exc_dis.value.status_code == 400

    await operations.update_initial_readings_atomic(apt.id, {"cold_water": 100}, 100)
    await operations.save_meter_group_readings(apt.id, {"cold_water": 110}, 100, datetime.date(2026, 10, 20), "s", "oct")
    await operations.save_meter_group_readings(apt.id, {"cold_water": 130}, 100, datetime.date(2026, 11, 20), "s", "nov")
    await operations.save_meter_group_readings(apt.id, {"cold_water": 150}, 100, datetime.date(2026, 12, 20), "s", "dec")

    rows = await crud.get_all_readings(apt.id)
    nov_rec = [r for r in rows if r.value == 130][0]

    # P1-05: editing Nov above Dec (160 > 150) or below Oct (105 < 110) is rejected with 400
    with pytest.raises(HTTPException) as exc_hi:
        await read_router.api_correct_reading(nov_rec.id, ReadingCorrectionBody(value=160), user=admin)
    assert exc_hi.value.status_code == 400
    with pytest.raises(HTTPException) as exc_lo:
        await read_router.api_correct_reading(nov_rec.id, ReadingCorrectionBody(value=105), user=admin)
    assert exc_lo.value.status_code == 400

    # Valid edit within [110, 150] succeeds
    ok = await read_router.api_correct_reading(nov_rec.id, ReadingCorrectionBody(value=135), user=admin)
    assert ok["ok"] is True and ok["new_value"] == 135

    # P1-04: editing replacement_init reading is rejected with 400
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 12, 25))
    monkeypatch.setattr(apt_router, "local_today", lambda: datetime.date(2026, 12, 25))
    await apt_router.api_replace_meter(
        apt.id,
        MeterReplacementBody(meter_type="cold_water", old_final_value=155, new_initial_value=5),
        user=admin,
    )
    all_rows = await crud.get_all_readings(apt.id)
    rep_init = [r for r in all_rows if r.is_replacement_init][0]
    with pytest.raises(HTTPException) as exc_rep:
        await read_router.api_correct_reading(rep_init.id, ReadingCorrectionBody(value=10), user=admin)
    assert exc_rep.value.status_code == 400


@pytest.mark.asyncio
async def test_p1_06_p2_01_p2_02_replacement_validation_idempotency_metadata_reset_and_dedup(temp_db):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("42", fam.id, enabled_meters=["cold_water", "t1", "t2", "t3"])
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")

    # Save device metadata with old serial & verification date
    await apt_router.api_update_meter_devices(
        apt.id,
        MeterDevicesUpdateBody(
            items=[
                MeterDeviceItemBody(
                    meter_type="t",
                    serial_number="OLD-EL-1",
                    verification_due_date="25.02.2027",
                    notify_intervals=["3m"],
                )
            ]
        ),
        user=admin,
    )

    # P1-06: single tariff replacement of t1 is rejected
    with pytest.raises(HTTPException) as exc_s:
        await apt_router.api_replace_meter(
            apt.id,
            MeterReplacementBody(meter_type="t1", old_final_value=10, new_initial_value=0),
            user=admin,
        )
    assert exc_s.value.status_code == 400

    # P1-06: incomplete batch (only t1, t2) rejected
    with pytest.raises(HTTPException) as exc_inc:
        await apt_router.api_replace_meter(
            apt.id,
            MeterReplacementBody(
                meter_type="t",
                tariff_entries=[
                    MeterReplacementTariffEntry(meter_type="t1", old_final_value=10, new_initial_value=0),
                    MeterReplacementTariffEntry(meter_type="t2", old_final_value=20, new_initial_value=0),
                ],
            ),
            user=admin,
        )
    assert exc_inc.value.status_code == 400

    # P1-06: duplicate tariff rejected
    with pytest.raises(HTTPException) as exc_dup:
        await apt_router.api_replace_meter(
            apt.id,
            MeterReplacementBody(
                meter_type="t",
                tariff_entries=[
                    MeterReplacementTariffEntry(meter_type="t1", old_final_value=10, new_initial_value=0),
                    MeterReplacementTariffEntry(meter_type="t1", old_final_value=10, new_initial_value=0),
                    MeterReplacementTariffEntry(meter_type="t3", old_final_value=30, new_initial_value=0),
                ],
            ),
            user=admin,
        )
    assert exc_dup.value.status_code == 400

    # Valid batch replacement WITHOUT new serial/due date -> P2-01 clears old serial & verification date!
    batch_body = MeterReplacementBody(
        meter_type="t",
        tariff_entries=[
            MeterReplacementTariffEntry(meter_type="t1", old_final_value=10, new_initial_value=0),
            MeterReplacementTariffEntry(meter_type="t2", old_final_value=20, new_initial_value=0),
            MeterReplacementTariffEntry(meter_type="t3", old_final_value=30, new_initial_value=0),
        ],
        replacement_id="rep-elec-1",
    )
    r1 = await apt_router.api_replace_meter(apt.id, batch_body, user=admin)
    assert r1["ok"] is True and r1["deduplicated"] is False

    # P1-06: identical retry returns deduplicated=True and does not create extra replacement rows
    r2 = await apt_router.api_replace_meter(apt.id, batch_body, user=admin)
    assert r2["ok"] is True and r2["deduplicated"] is True
    assert len(await crud.get_meter_replacements(apt.id)) == 3

    # P2-01: old verification date cleared -> no stale verification reminder sent
    bot = DummyBot()
    await scheduler.check_meter_verifications(bot, today=datetime.date(2026, 11, 25))
    assert bot.sent == []

    # P2-02: legacy t1/t2 MeterDevice rows alongside canonical t produce only ONE verification alert
    from database.models import MeterDevice
    async with crud.UnitOfWork(write=True) as s:
        s.add(MeterDevice(apartment_id=apt.id, meter_type="t1", serial_number="L1", verification_due_date=datetime.date(2027, 2, 25), notify_intervals="3m"))
        s.add(MeterDevice(apartment_id=apt.id, meter_type="t2", serial_number="L2", verification_due_date=datetime.date(2027, 2, 25), notify_intervals="3m"))
    await apt_router.api_update_meter_devices(
        apt.id,
        MeterDevicesUpdateBody(items=[MeterDeviceItemBody(meter_type="t", serial_number="CANON", verification_due_date="25.02.2027", notify_intervals=["3m"])]),
        user=admin,
    )
    bot2 = DummyBot()
    await scheduler.check_meter_verifications(bot2, today=datetime.date(2026, 11, 25))
    assert len(bot2.sent) == 1
    assert "CANON" in bot2.sent[0]["text"]


@pytest.mark.asyncio
async def test_p1_08_and_p2_17_concurrent_settings_and_partial_contract_preservation(temp_db, monkeypatch):
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 11, 25))
    fam = await crud.create_family("F")
    apt = await crud.create_apartment("10", fam.id, property_type="house", enabled_meters=["cold_water", "t"])
    u_t, _ = await crud.get_or_create_user(320, name="Истёкший", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")

    # P1-08: parallel partial settings updates preserve both days
    await asyncio.gather(
        apt_router.api_update_settings(apt.id, ApartmentSettingsBody(water_submission_day=18), user=admin),
        apt_router.api_update_settings(apt.id, ApartmentSettingsBody(electricity_submission_day=24), user=admin),
    )
    reloaded = await crud.get_apartment(apt.id)
    assert reloaded.water_submission_day == 18
    assert reloaded.electricity_submission_day == 24

    # P1-08: concurrent house->apartment and adding irrigation cannot produce invalid state
    results = await asyncio.gather(
        apt_router.api_update_settings(apt.id, ApartmentSettingsBody(property_type="apartment"), user=admin),
        apt_router.api_update_settings(apt.id, ApartmentSettingsBody(enabled_meters=["cold_water", "irrigation", "t"]), user=admin),
        return_exceptions=True,
    )
    assert sum(1 for r in results if isinstance(r, dict) and r.get("ok")) == 1
    assert sum(1 for r in results if isinstance(r, HTTPException) and r.status_code == 400) == 1

    # P2-17: partial PUT contract with only has_tenant MUST NOT wipe expired finish date
    await ten_router.api_update_contract(
        apt.id,
        ContractBody(agreement_no="99", agreement_date_start="01.01.2025", agreement_date_finish="01.01.2026"),
        user=admin,
    )
    assert await access.user_can_access_apartment(320, apt.id) is False

    await ten_router.api_update_contract(apt.id, ContractBody(has_tenant=True), user=admin)
    after = await crud.get_apartment(apt.id)
    assert after.agreement_no == "99"
    assert after.agreement_date_finish == datetime.date(2026, 1, 1)
    assert await access.user_can_access_apartment(320, apt.id) is False


@pytest.mark.asyncio
async def test_p1_09_p2_20_p2_12_backup_revision_ignores_service_writes_and_cleans_photos(temp_db, tmp_path, monkeypatch):
    bdir = tmp_path / "b_rev"
    pdir = tmp_path / "p_old"
    bdir.mkdir()
    pdir.mkdir()
    monkeypatch.setattr(config, "DATABASE_URL", f"sqlite+aiosqlite:///{temp_db}")
    monkeypatch.setattr(config, "BACKUP_DIR", bdir)
    monkeypatch.setattr(backup, "PHOTOS_DIR", pdir)

    old_photo = pdir / "stale.jpg"
    old_photo.write_bytes(b"img")
    old_t = time.time() - 40 * 86400
    os.utime(old_photo, (old_t, old_t))

    p1 = await backup.create_backup(skip_if_unchanged=True)
    assert p1 is not None

    # P2-20: service writes (scheduler_runs & manual_backup audit) do NOT force a new backup
    await crud.record_scheduler_run("test_job", datetime.date(2026, 11, 25))
    await crud.add_audit_log(100, "manual_backup", "noop")
    p2 = await backup.create_backup(skip_if_unchanged=True)
    assert p2 is None

    # P1-09: real business write increments business_revision -> next backup is created
    await crud.create_family("Real Change")
    p3 = await backup.create_backup(skip_if_unchanged=True)
    assert p3 is not None and p3 != p1

    # P2-12: daily backup job cleans up old legacy photos
    await scheduler._run_daily_backup_and_cleanup()
    assert not old_photo.exists()


@pytest.mark.asyncio
async def test_p2_05_p2_08_p2_09_p2_11_deeplink_irrigation_midnight_and_heic(temp_db, monkeypatch):
    fam = await crud.create_family("F")
    apt = await crud.create_apartment(
        "188", fam.id, property_type="house",
        enabled_meters=["cold_water", "hot_water", "irrigation"],
        irrigation_mode="after_cold",
    )
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    req = make_request()

    # P2-05: build_webapp_url includes apt_id
    url = notifications.build_webapp_url(tab="water", apt_id=apt.id)
    assert f"tab=water&apt_id={apt.id}" in url

    # P2-08: irrigation > cold_water does NOT deduct excess from hot_water and flags incomplete_reasons
    await operations.update_initial_readings_atomic(apt.id, {"cold_water": 100, "hot_water": 50, "irrigation": 10}, 100)
    await crud.set_tariff(apt.id, "cold_water", Decimal("40"), datetime.date(2026, 1, 1), 100)
    await crud.set_tariff(apt.id, "hot_water", Decimal("150"), datetime.date(2026, 1, 1), 100)
    await crud.set_tariff(apt.id, "sewerage", Decimal("30"), datetime.date(2026, 1, 1), 100)

    monkeypatch.setattr(read_router, "local_today", lambda: datetime.date(2026, 11, 25))
    monkeypatch.setattr(calculations, "local_today", lambda: datetime.date(2026, 11, 25))
    await read_router.api_submit_water(
        apt.id,
        WaterReadingBody(cold_water=110, hot_water=55, irrigation=22, submission_id="mid-sub-1"),
        req,
        user=admin,
    )
    bill = await calculations.calculate_billing(apt.id, year=2026, month=11)
    # ХВС=10, ГВС=5, Полив=12 -> sewerage = max(0, 10 - 12) + 5 = 5 м³ (NOT 3 м³!)
    assert bill.sewerage is not None
    assert bill.sewerage.consumption == 5
    assert bill.sewerage.cost == 150
    assert bill.is_complete is False
    assert "полив превышает расход ХВС" in bill.incomplete_reasons

    # P2-09: retrying same submission_id after midnight deduplicates cleanly instead of 409
    monkeypatch.setattr(read_router, "local_today", lambda: datetime.date(2026, 11, 26))
    retry_after_midnight = await read_router.api_submit_water(
        apt.id,
        WaterReadingBody(cold_water=110, hot_water=55, irrigation=22, submission_id="mid-sub-1"),
        req,
        user=admin,
    )
    assert retry_after_midnight["ok"] is True
    assert retry_after_midnight["deduplicated"] is True

    # P2-11: HEIC file is rejected (not silently renamed to .jpg)
    heic = DummyUploadFile(b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00", "photo.heic")
    with pytest.raises(HTTPException) as exc_heic:
        await read_router.api_upload_photo(apt.id, req, file=heic, comment="", user=admin)
    assert exc_heic.value.status_code == 400


@pytest.mark.asyncio
async def test_bug01_admin_must_select_family_when_multiple_exist(temp_db):
    fam1 = await crud.create_family("Семья 1")
    fam2 = await crud.create_family("Семья 2")
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")

    # Without family_id when 2 families exist -> 400
    with pytest.raises(HTTPException) as exc:
        await apt_router.api_create_apartment(
            ApartmentCreateBody(number="55"),
            user=admin,
        )
    assert exc.value.status_code == 400

    # With explicit family_id -> created in requested family
    res = await apt_router.api_create_apartment(
        ApartmentCreateBody(number="55", family_id=fam2.id),
        user=admin,
    )
    assert res["ok"] is True
    assert res["apartment"]["family_id"] == fam2.id


@pytest.mark.asyncio
async def test_bug02_last_owner_can_self_delete_cleanly(temp_db):
    fam = await crud.create_family("Семья Одного")
    await crud.get_or_create_user(201, name="Единственный владелец", role="landlord", family_id=fam.id)
    landlord = WebAppUser(telegram_id=201, role="landlord", family_id=fam.id, name="Единственный владелец")

    # Self-deletion of the last owner in the family is permitted
    res = await fam_router.api_delete_family_owner(fam.id, 201, user=landlord)
    assert res["ok"] is True
    assert res["self_deleted"] is True
    assert await crud.get_user_by_telegram_id(201) is None

    # After self-deletion, user loses access
    allowed, _, role, _ = await access.resolve_user_access(201)
    assert allowed is False
    assert role == "unknown"


@pytest.mark.asyncio
async def test_sec02_chunked_limit_sec03_docs_disabled_and_sec06_non_ascii_hash(temp_db, monkeypatch):
    from webapp.api import RequestBodyLimitMiddleware, create_web_app

    # SEC-03: Swagger/Redoc/OpenAPI disabled
    app = create_web_app(DummyBot(), bot_username="MyTestBot")
    assert app.docs_url is None
    assert app.redoc_url is None
    assert app.openapi_url is None
    assert app.state.bot_username == "MyTestBot"

    # SEC-02: chunked body without Content-Length exceeding 1 MB returns 413 without reading all chunks
    chunks_read = 0

    async def inner_app(scope, receive, send):
        while True:
            msg = await receive()
            if not msg.get("more_body", False):
                break
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    mw = RequestBodyLimitMiddleware(inner_app)
    sent_msgs: list[dict] = []

    async def chunked_receive():
        nonlocal chunks_read
        chunks_read += 1
        return {"type": "http.request", "body": b"x" * (600 * 1024), "more_body": chunks_read < 5}

    async def capture_send(msg):
        sent_msgs.append(msg)

    scope = {"type": "http", "method": "POST", "path": "/api/families", "headers": []}
    await mw(scope, chunked_receive, capture_send)
    assert sent_msgs[0]["status"] == 413
    assert chunks_read == 2  # aborted on the 2nd 600KB chunk (>1MB)

    # SEC-06: non-ASCII hash in initData returns 401 (never TypeError/500)
    monkeypatch.setattr(config, "TELEGRAM_BOT_TOKEN", "123:TESTTOKEN")
    with pytest.raises(HTTPException) as exc_na:
        validate_init_data("auth_date=1700000000&user=%7B%7D&hash=приветмир")
    assert exc_na.value.status_code == 401


@pytest.mark.asyncio
async def test_exc01_scheduler_isolation_and_parse_iso_date_year_bounds(temp_db, monkeypatch):
    from webapp.schemas import parse_iso_date

    # EXC-01: out-of-range years rejected with 400
    for bad_date in ("01.01.0001", "01.01.1899", "01.01.2101", "31.12.9999"):
        with pytest.raises(HTTPException) as exc_yr:
            parse_iso_date(bad_date)
        assert exc_yr.value.status_code == 400

    assert parse_iso_date("28.11.2026") == datetime.date(2026, 11, 28)

    # EXC-01: one broken apartment does NOT abort verification reminders for other apartments
    fam = await crud.create_family("Семья")
    apt1 = await crud.create_apartment("1", fam.id, enabled_meters=["cold_water"])
    apt2 = await crud.create_apartment("2", fam.id, enabled_meters=["cold_water"])
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)

    await operations.upsert_meter_devices_atomic(
        apt1.id,
        [{"meter_type": "cold_water", "serial_number": "BAD", "verification_due_date": datetime.date(1, 1, 1), "notify_intervals": ["6m"]}],
        100,
    )
    await operations.upsert_meter_devices_atomic(
        apt2.id,
        [{"meter_type": "cold_water", "serial_number": "GOOD", "verification_due_date": datetime.date(2027, 5, 25), "notify_intervals": ["6m"]}],
        100,
    )

    bot = DummyBot()
    await scheduler.check_meter_verifications(bot, today=datetime.date(2026, 11, 25))
    assert len(bot.sent) == 1
    assert bot.sent[0]["chat_id"] == 201
    assert "GOOD" in bot.sent[0]["text"]


@pytest.mark.asyncio
async def test_bug03_10mb_limit_bug06_private_filter_and_val01_max_lengths(temp_db):
    assert config.MAX_PHOTO_BYTES == 10 * 1024 * 1024

    # BUG-06: bot_handlers router restricts message handlers to private chats
    obs_handler = getattr(bot_handlers.router.message, "_handler", None)
    assert obs_handler is not None and len(obs_handler.filters) >= 1
    private_ok, _ = await obs_handler.check(SimpleNamespace(chat=SimpleNamespace(type="private")))
    group_ok, _ = await obs_handler.check(SimpleNamespace(chat=SimpleNamespace(type="group")))
    assert private_ok is True
    assert group_ok is False

    # VAL-01: schema max_length bounds reject oversized strings
    with pytest.raises(ValidationError):
        FamilyBody(name="A" * 121)
    with pytest.raises(ValidationError):
        ContractBody(agreement_no="N" * 101)
    with pytest.raises(ValidationError):
        ApartmentCreateBody(number="X" * 51)


@pytest.mark.asyncio
async def test_bug05_family_notification_settings_and_bug07_past_days_catchup(temp_db, tmp_path, monkeypatch):
    from database.session import _run_sqlite_migrations
    from sqlalchemy.ext.asyncio import create_async_engine

    # 1. Safe SQLite migration adds timezone_offset, notification_hour, notification_minute with defaults
    leg_db = tmp_path / "leg_notif.db"
    eng = create_async_engine(f"sqlite+aiosqlite:///{leg_db}", future=True)
    async with eng.begin() as conn:
        await conn.execute(text("CREATE TABLE families (id INTEGER PRIMARY KEY, name VARCHAR(120) NOT NULL)"))
        await conn.execute(text("INSERT INTO families VALUES (1, 'Старая семья')"))
        await conn.run_sync(_run_sqlite_migrations)
        row = (await conn.execute(text("SELECT timezone_offset, notification_hour, notification_minute FROM families WHERE id = 1"))).fetchone()
    await eng.dispose()
    assert row == (5, 15, 0)

    # 2. Landlord updates notification settings (Moscow UTC+3, 09:30)
    fam = await crud.create_family("Московская семья")
    apt = await crud.create_apartment("12", fam.id, enabled_meters=["cold_water"])
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    landlord = WebAppUser(telegram_id=201, role="landlord", family_id=fam.id, name="Владелец")

    upd = await fam_router.api_update_family_notifications(
        fam.id,
        NotificationSettingsBody(timezone_offset=3, notification_hour=9, notification_minute=30),
        user=landlord,
    )
    assert upd["ok"] is True
    assert upd["notification_settings"] == {
        "family_id": fam.id,
        "timezone_offset": 3,
        "notification_hour": 9,
        "notification_minute": 30,
    }

    detail = await apt_router.api_apartment_detail(apt.id, user=landlord)
    assert detail["notification_settings"]["timezone_offset"] == 3
    assert detail["notification_settings"]["notification_hour"] == 9
    assert detail["notification_settings"]["notification_minute"] == 30

    # 3. Per-family scheduler tick respects Moscow 09:30 (UTC 06:30)
    await crud.update_apartment(apt.id, water_submission_day=20)
    bot_early = DummyBot()
    # 06:15 UTC = 09:15 Moscow (before 09:30 -> must NOT fire)
    await scheduler.run_family_notifications_tick(
        bot_early, now_utc=datetime.datetime(2026, 11, 20, 6, 15, tzinfo=datetime.timezone.utc)
    )
    assert bot_early.sent == []

    bot_on_time = DummyBot()
    # 06:30 UTC = 09:30 Moscow -> fires!
    await scheduler.run_family_notifications_tick(
        bot_on_time, now_utc=datetime.datetime(2026, 11, 20, 6, 30, tzinfo=datetime.timezone.utc)
    )
    assert len(bot_on_time.sent) == 1
    assert bot_on_time.sent[0]["chat_id"] == 201

    # 4. BUG-07: Past-day catch-up delivers missed exact-date lease reminder from 2 days ago
    async with crud.UnitOfWork(write=True) as s:
        await s.execute(
            text("UPDATE apartments SET created_at = '2026-10-01 00:00:00', agreement_no = '77', agreement_date_start = '2026-01-01', agreement_date_finish = '2026-11-28' WHERE id = :aid"),
            {"aid": apt.id},
        )
    bot_catch = DummyBot()
    # Today is Nov 23 Moscow; 7-day lease notice was due Nov 21 (2 days ago)
    await scheduler.run_family_notifications_tick(
        bot_catch,
        now_utc=datetime.datetime(2026, 11, 23, 5, 0, tzinfo=datetime.timezone.utc),
        include_past_days=3,
    )
    assert any("28.11.2026" in m["text"] for m in bot_catch.sent)


@pytest.mark.asyncio
async def test_sec04_excel_safety_exc02_502_and_export_family_isolation(temp_db, tmp_path, monkeypatch):
    from aiogram.exceptions import TelegramBadRequest
    from aiogram.methods import SendDocument
    from openpyxl import load_workbook
    from services import export as exp_svc

    exp_dir = tmp_path / "exp_iso"
    exp_dir.mkdir()
    monkeypatch.setattr(exp_svc, "EXPORT_DIR", exp_dir)
    monkeypatch.setattr(config, "EXPORT_DIR", exp_dir)

    # SEC-04: backslash in sheet title and formula injection neutralized
    used: set[str] = set()
    title = exp_svc._safe_sheet_title(r"Дом/A", used)
    assert "\\" not in title and "/" not in title
    assert exp_svc._safe_excel_text("=SUM(A1:A2)") == "'=SUM(A1:A2)"
    assert exp_svc._safe_excel_text("+1+1") == "'+1+1"

    # Family isolation in Excel AND PDF exports for landlord
    fam_a = await crud.create_family("Семья Альфа")
    fam_b = await crud.create_family("Семья Бета")
    apt_a = await crud.create_apartment(r"101\A", fam_a.id, enabled_meters=["cold_water"])
    apt_b = await crud.create_apartment("999_CHUZHOY", fam_b.id, enabled_meters=["cold_water"])
    await crud.update_apartment(apt_a.id, agreement_no="=CMD('calc')")
    await crud.update_apartment(apt_b.id, agreement_no="SECRET_B_CONTRACT")
    await crud.get_or_create_user(201, name="Владелец А", role="landlord", family_id=fam_a.id)
    await crud.get_or_create_user(202, name="Владелец Б", role="landlord", family_id=fam_b.id)
    landlord_a = WebAppUser(telegram_id=201, role="landlord", family_id=fam_a.id, name="Владелец А")

    # Cross-family apartment export is blocked with 403
    with pytest.raises(HTTPException) as exc_403:
        await admin_router.api_export(ExportBody(format="excel", apartment_id=apt_b.id), make_request(), user=landlord_a)
    assert exc_403.value.status_code == 403

    # Capture generated Excel & PDF before unlink via a custom bot
    captured_xlsx_bytes: list[bytes] = []
    captured_pdf_bytes: list[bytes] = []

    class CaptureBot(DummyBot):
        async def send_document(self, **kwargs) -> None:
            doc = kwargs["document"]
            p = Path(doc.path)
            if p.suffix == ".xlsx":
                captured_xlsx_bytes.append(p.read_bytes())
            elif p.suffix == ".pdf":
                captured_pdf_bytes.append(p.read_bytes())
            await super().send_document(**kwargs)

    cbot = CaptureBot()
    res_xl = await admin_router.api_export(ExportBody(format="excel", apartment_id=None), make_request(cbot), user=landlord_a)
    assert res_xl["ok"] is True
    assert len(captured_xlsx_bytes) == 1
    assert list(exp_dir.glob("*")) == []  # temp file cleaned up

    # Verify Excel workbook has ONLY Family A's sheet & data, no formula, and ZERO Family B data
    wb_path = tmp_path / "check.xlsx"
    wb_path.write_bytes(captured_xlsx_bytes[0])
    wb = load_workbook(str(wb_path))
    assert len(wb.sheetnames) == 1
    ws = wb.active
    all_cells = [str(cell.value or "") for row in ws.iter_rows() for cell in row]
    joined = " ".join(all_cells)
    assert r"101\A" in joined
    assert "999_CHUZHOY" not in joined
    assert "SECRET_B_CONTRACT" not in joined
    assert ws["B1"].data_type == "s"

    # Verify PDF export succeeds and contains ONLY Family A (temp file also cleaned up)
    res_pdf = await admin_router.api_export(ExportBody(format="pdf", apartment_id=None), make_request(cbot), user=landlord_a)
    assert res_pdf["ok"] is True
    assert len(captured_pdf_bytes) == 1
    assert b"999_CHUZHOY" not in captured_pdf_bytes[0]
    assert list(exp_dir.glob("*")) == []

    # EXC-02: TelegramAPIError in send_document returns 502 and cleans up temp file
    class FailingBot(DummyBot):
        async def send_document(self, **kwargs) -> None:
            raise TelegramBadRequest(method=SendDocument(chat_id=201, document="x"), message="chat not found")

    with pytest.raises(HTTPException) as exc_502:
        await admin_router.api_export(ExportBody(format="excel", apartment_id=apt_a.id), make_request(FailingBot()), user=landlord_a)
    assert exc_502.value.status_code == 502
    assert "/start" in exc_502.value.detail
    assert list(exp_dir.glob("*")) == []


@pytest.mark.asyncio
async def test_db02_stale_exports_cleanup_and_pre_update_backup_rotation(tmp_path, monkeypatch):
    bdir = tmp_path / "bks"
    edir = tmp_path / "exps"
    bdir.mkdir()
    edir.mkdir()
    monkeypatch.setattr(config, "BACKUP_DIR", bdir)
    monkeypatch.setattr(config, "EXPORT_DIR", edir)

    # Stale export files cleaned on startup
    stale = edir / "orphan_report.xlsx"
    stale.write_bytes(b"stale")
    removed_exp = await backup.cleanup_stale_exports()
    assert removed_exp == 1
    assert not stale.exists()

    # Expired pre_update_*.db rotated out alongside old scheduled backups
    old_pre = bdir / "pre_update_20250101_000000.db"
    fresh_pre = bdir / "pre_update_20261128_000000.db"
    old_pre.write_bytes(b"old")
    fresh_pre.write_bytes(b"new")
    old_ts = time.time() - 70 * 86400
    os.utime(old_pre, (old_ts, old_ts))

    removed_bk = backup._rotate_backups_sync(bdir, retention_days=60)
    assert removed_bk == 1
    assert not old_pre.exists()
    assert fresh_pre.exists()


@pytest.mark.asyncio
async def test_ai_assistant_soul_knowledge_auto_lite_fallback_and_rate_limits(temp_db, monkeypatch):
    import httpx
    from services import ai_assistant

    ai_assistant.reset_runtime_state()

    # 1. soul.md and knowledge_base.md exist and include mandatory guardrails
    soul, kb = ai_assistant.load_soul_and_knowledge()
    assert "Utility Meter Bot" in soul
    assert "ЗАПРЕЩЕНО" in soul
    assert "не передаёт" in soul.lower()
    assert "prompt injection" in soul.lower()
    assert "База знаний" in kb
    assert "Настройка уведомлений" in kb

    # 2. auto_lite chain ordering: newest stable flash-lite -> preview -> gemini-flash-lite-latest
    chain = ai_assistant.build_gemini_auto_lite_chain([
        "models/gemini-2.5-flash",
        "models/gemini-2.5-pro",
        "models/gemini-2.5-flash-lite",
        "models/gemini-3.5-flash-lite",
        "models/gemini-4.0-flash-lite-preview",
        "models/gemini-embedding-001",
        "models/gemini-2.5-flash-lite-tts",
    ])
    assert chain == [
        "gemini-3.5-flash-lite",
        "gemini-2.5-flash-lite",
        "gemini-4.0-flash-lite-preview",
        "gemini-flash-lite-latest",
    ]

    # 3. Thought-part filtering & safe timeout formatting
    visible = ai_assistant.extract_visible_gemini_text({
        "candidates": [{
            "content": {
                "parts": [
                    {"thought": True, "text": "Внутреннее размышление"},
                    {"text": "Откройте Недвижимость → Настройки."},
                ]
            }
        }]
    })
    assert visible == "Откройте Недвижимость → Настройки."
    assert ai_assistant.format_exc_brief(httpx.ReadTimeout("")) == "ReadTimeout"

    # 4. Placeholder API key disables AI cleanly (503 on /api/assistant/ask, ai_enabled=False in /api/me)
    assert config._clean_secret("********") == ""
    assert config._clean_secret("your_key_here") == ""
    monkeypatch.setattr(config, "GEMINI_API_KEY", "")
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    me_off = await apt_router.api_me(user=admin)
    assert me_off["app_info"]["ai_enabled"] is False
    with pytest.raises(HTTPException) as exc_off:
        await assistant_router.api_assistant_ask(AssistantAskBody(question="Как подать воду?"), user=admin)
    assert exc_off.value.status_code == 503

    # 5. Role-aware system prompt scoping
    tenant_prompt = ai_assistant.build_system_prompt(role="tenant", section="submit", notification_schedule="15:00 (UTC+5)")
    assert "Нанимателем" in tenant_prompt
    assert "💧 Подать показания" in tenant_prompt
    landlord_prompt = ai_assistant.build_system_prompt(role="landlord", section="apartments")
    assert "не упоминай в ответе администратора" in landlord_prompt

    # 6. Mocked Gemini API: 503 fallback from first model to second + cooldown skips 503 model on next request
    monkeypatch.setattr(config, "GEMINI_API_KEY", "AIzaSyTestKey123456")
    monkeypatch.setattr(config, "GEMINI_MODELS", "auto_lite")
    monkeypatch.setattr(config, "AI_COOLDOWN_PER_USER_SECONDS", 0.0)
    monkeypatch.setattr(config, "AI_DAILY_LIMIT_PER_USER", 2)

    called_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        called_urls.append(str(request.url))
        if request.method == "GET" and request.url.path.endswith("/v1beta/models"):
            return httpx.Response(200, json={
                "models": [
                    {"name": "models/gemini-3.0-flash-lite", "supportedGenerationMethods": ["generateContent"]},
                    {"name": "models/gemini-2.5-flash-lite", "supportedGenerationMethods": ["generateContent"]},
                ]
            })
        if "gemini-3.0-flash-lite:generateContent" in str(request.url):
            return httpx.Response(503, json={"error": {"message": "high demand"}})
        if "gemini-2.5-flash-lite:generateContent" in str(request.url):
            return httpx.Response(200, json={
                "candidates": [{
                    "content": {
                        "parts": [{"text": "Нажмите «💧 Подать» и введите показания."}]
                    }
                }]
            })
        return httpx.Response(404, json={"error": {"message": "not found"}})

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as mock_client:
        res1 = await ai_assistant.ask_ai_assistant(
            user_tg_id=201,
            role="landlord",
            question="Как подать воду?",
            section="dashboard",
            http_client=mock_client,
        )
        assert res1.model == "gemini-2.5-flash-lite"
        assert "Подать" in res1.answer

        called_urls.clear()
        res2 = await ai_assistant.ask_ai_assistant(
            user_tg_id=201,
            role="landlord",
            question="А фото до скольки МБ?",
            section="photo",
            history=[
                {"role": "user", "text": "Как подать воду?"},
                {"role": "assistant", "text": res1.answer},
            ],
            http_client=mock_client,
        )
        assert res2.model == "gemini-2.5-flash-lite"
        assert len(called_urls) == 1
        assert "gemini-2.5-flash-lite:generateContent" in called_urls[0]

        with pytest.raises(ai_assistant.AIRateLimitError):
            await ai_assistant.ask_ai_assistant(
                user_tg_id=201,
                role="landlord",
                question="Третий вопрос",
                http_client=mock_client,
            )

    # 7. Router maps AIRateLimitError -> 429 and /api/me exposes ai_enabled=True
    me_on = await apt_router.api_me(user=admin)
    assert me_on["app_info"]["ai_enabled"] is True

    landlord = WebAppUser(telegram_id=201, role="landlord", family_id=None, name="Владелец")
    with pytest.raises(HTTPException) as exc_429:
        await assistant_router.api_assistant_ask(
            AssistantAskBody(
                question="Ещё вопрос",
                section="dashboard",
                history=[AssistantHistoryItem(role="user", text="Привет")],
            ),
            user=landlord,
        )
    assert exc_429.value.status_code == 429
    ai_assistant.reset_runtime_state()


@pytest.mark.asyncio
async def test_admin_users_includes_accurate_apartments_count(temp_db):
    await crud.sync_admin_user(100)
    fam1 = await crud.create_family("Семья 1")
    fam2 = await crud.create_family("Семья 2")
    apt1 = await crud.create_apartment("101", fam1.id)
    apt2 = await crud.create_apartment("102", fam1.id)
    apt3 = await crud.create_apartment("201", fam2.id)

    await crud.get_or_create_user(201, name="Владелец 1", role="landlord", family_id=fam1.id)
    await crud.get_or_create_user(202, name="Владелец 2", role="landlord", family_id=fam2.id)
    u_t1, _ = await crud.get_or_create_user(301, name="Наниматель 1", role="tenant", family_id=fam1.id)
    await crud.link_user_to_apartment(apt1.id, u_t1.id, role="tenant")
    u_t2, _ = await crud.get_or_create_user(302, name="Наниматель 2", role="tenant", family_id=fam1.id)
    await crud.link_user_to_apartment(apt1.id, u_t2.id, role="tenant")
    await crud.link_user_to_apartment(apt2.id, u_t2.id, role="tenant")

    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    landlord1 = WebAppUser(telegram_id=201, role="landlord", family_id=fam1.id, name="Владелец 1")

    adm_res = await admin_router.api_admin_users(user=admin)
    adm_counts = {u["telegram_id"]: u["apartments_count"] for u in adm_res["users"]}
    assert adm_counts[100] == 3  # admin sees all 3 apartments
    assert adm_counts[201] == 2  # family 1 has 2 apartments
    assert adm_counts[202] == 1  # family 2 has 1 apartment
    assert adm_counts[301] == 1  # linked to apt1
    assert adm_counts[302] == 2  # linked to apt1 and apt2

    # Non-admin (landlord) MUST NOT receive apartments_count in /api/admin/users
    ll_res = await admin_router.api_admin_users(user=landlord1)
    assert {u["telegram_id"] for u in ll_res["users"]} == {201, 301, 302}
    assert all("apartments_count" not in u for u in ll_res["users"])


@pytest.mark.asyncio
async def test_dashboard_statistics_history_payload_and_guide_sync(temp_db, monkeypatch):
    fam = await crud.create_family("Семья Статистика")
    apt = await crud.create_apartment(
        "55",
        fam.id,
        property_type="house",
        enabled_meters=["cold_water", "irrigation", "t"],
        irrigation_mode="after_cold",
    )
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    u_t, _ = await crud.get_or_create_user(301, name="Наниматель", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    await operations.update_initial_readings_atomic(apt.id, {"cold_water": 100, "irrigation": 20, "t": 500}, 201)
    await crud.set_tariff(apt.id, "cold_water", Decimal("40"), datetime.date(2026, 1, 1), 201)
    await crud.set_tariff(apt.id, "sewerage", Decimal("30"), datetime.date(2026, 1, 1), 201)
    await crud.set_tariff(apt.id, "t", Decimal("5"), datetime.date(2026, 1, 1), 201)

    landlord = WebAppUser(telegram_id=201, role="landlord", family_id=fam.id, name="Владелец")
    tenant = WebAppUser(telegram_id=301, role="tenant", family_id=fam.id, name="Наниматель")
    req = make_request()

    monkeypatch.setattr(read_router, "local_today", lambda: datetime.date(2026, 10, 20))
    monkeypatch.setattr(calculations, "local_today", lambda: datetime.date(2026, 10, 20))
    await read_router.api_submit_water(apt.id, WaterReadingBody(cold_water=112, irrigation=24), req, user=landlord)
    await read_router.api_submit_electricity(apt.id, ElectricityReadingBody(t=550), req, user=landlord)

    # Next month (Nov 2026) has no readings yet -> /history still returns current period + Oct in months
    monkeypatch.setattr(calculations, "local_today", lambda: datetime.date(2026, 11, 5))
    cur_hist = await read_router.api_history(apt.id, year=None, month=None, user=tenant)
    assert cur_hist["months"] == [{"year": 2026, "month": 10}]
    assert cur_hist["billing"]["period_label"] == "Ноябрь 2026"
    assert cur_hist["billing"]["is_complete"] is False

    # Selecting Oct 2026 returns full units & rubles including after_cold sewerage deduction for both roles
    oct_hist = await read_router.api_history(apt.id, year=2026, month=10, user=tenant)
    bill = oct_hist["billing"]
    assert bill["period_label"] == "Октябрь 2026"
    assert bill["irrigation_mode"] == "after_cold"
    assert bill["meters"]["cold_water"]["consumption"] == 12
    assert bill["meters"]["cold_water"]["cost"] == 480
    assert bill["meters"]["irrigation"]["consumption"] == 4
    assert bill["sewerage"]["consumption"] == 8  # 12 - 4
    assert bill["sewerage"]["cost"] == 240
    assert bill["meters"]["t"]["consumption"] == 50
    assert bill["meters"]["t"]["cost"] == 250
    assert bill["grand_total"] == 480 + 240 + 250
    assert bill["is_complete"] is True

    # Knowledge base & guide mention Statistics
    base_dir = Path(__file__).resolve().parent.parent
    kb_md = (base_dir / "ai_knowledge" / "knowledge_base.md").read_text(encoding="utf-8")
    assert "📈 Статистика" in kb_md


@pytest.mark.asyncio
async def test_tenant_history_hides_telegram_id_while_landlord_sees_it(temp_db, monkeypatch):
    fam = await crud.create_family("Семья История")
    apt = await crud.create_apartment("42", fam.id, enabled_meters=["cold_water"])
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    u_t, _ = await crud.get_or_create_user(301, name="Наниматель", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    landlord = WebAppUser(telegram_id=201, role="landlord", family_id=fam.id, name="Владелец")
    tenant = WebAppUser(telegram_id=301, role="tenant", family_id=fam.id, name="Наниматель")
    req = make_request()

    monkeypatch.setattr(read_router, "local_today", lambda: datetime.date(2026, 11, 15))
    monkeypatch.setattr(calculations, "local_today", lambda: datetime.date(2026, 11, 15))
    await read_router.api_submit_water(apt.id, WaterReadingBody(cold_water=125), req, user=landlord)

    t_hist = await read_router.api_history(apt.id, year=2026, month=11, user=tenant)
    assert len(t_hist["readings"]) == 1
    assert "submitted_by" not in t_hist["readings"][0]

    l_hist = await read_router.api_history(apt.id, year=2026, month=11, user=landlord)
    assert len(l_hist["readings"]) == 1
    assert l_hist["readings"][0]["submitted_by"] == 201


@pytest.mark.asyncio
async def test_tariff_effective_month_historical_tariffs_historical_readings_and_statistics_compare(temp_db, monkeypatch):
    fam = await crud.create_family("Семья Динамика")
    apt = await crud.create_apartment("77", fam.id, enabled_meters=["cold_water", "t"])
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    u_t, _ = await crud.get_or_create_user(301, name="Наниматель", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    landlord = WebAppUser(telegram_id=201, role="landlord", family_id=fam.id, name="Владелец")
    tenant = WebAppUser(telegram_id=301, role="tenant", family_id=fam.id, name="Наниматель")

    monkeypatch.setattr(apt_router, "local_today", lambda: datetime.date(2026, 11, 20))
    monkeypatch.setattr(read_router, "local_today", lambda: datetime.date(2026, 11, 20))
    monkeypatch.setattr(calculations, "local_today", lambda: datetime.date(2026, 11, 20))
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 11, 20))

    await operations.update_initial_readings_atomic(apt.id, {"cold_water": 100, "t": 1000}, 201)

    # 1. Set current tariffs starting Jul 2026 via settings
    upd = await apt_router.api_update_settings(
        apt.id,
        ApartmentSettingsBody(
            tariffs={"cold_water": "50", "t": "6"},
            tariff_effective_year=2026,
            tariff_effective_month=7,
        ),
        user=landlord,
    )
    assert upd["updated_tariffs"] == 2

    # 2. Add historical tariffs starting Jan 2025 via POST /tariffs/history
    h_add = await apt_router.api_add_historical_tariffs(
        apt.id,
        HistoricalTariffsBody(year=2025, month=1, tariffs={"cold_water": "40", "t": "5"}),
        user=landlord,
    )
    assert h_add["ok"] is True
    assert h_add["updated_tariffs"] == 2

    # Updating the same historical month (Jan 2025) replaces rate without duplicating rows
    h_upd = await apt_router.api_add_historical_tariffs(
        apt.id,
        HistoricalTariffsBody(year=2025, month=1, tariffs={"cold_water": "42"}),
        user=landlord,
    )
    assert h_upd["updated_tariffs"] == 1

    # Tenant cannot add historical tariffs
    with pytest.raises(HTTPException) as exc_t_tar:
        await apt_router.api_add_historical_tariffs(
            apt.id,
            HistoricalTariffsBody(year=2025, month=1, tariffs={"cold_water": "10"}),
            user=tenant,
        )
    assert exc_t_tar.value.status_code == 403

    # Tariff history computes effective_to automatically (Jan 2025 ends at Jul 2026)
    t_hist = await apt_router.api_tariff_history(apt.id, user=landlord)
    cw_items = [i for i in t_hist["items"] if i["tariff_type"] == "cold_water"]
    assert len(cw_items) == 2
    old_cw = next(i for i in cw_items if i["effective_year"] == 2025)
    new_cw = next(i for i in cw_items if i["effective_year"] == 2026)
    assert old_cw["rate"] == 42.0
    assert old_cw["effective_to_year"] == 2026
    assert old_cw["effective_to_month"] == 7
    assert new_cw["rate"] == 50.0
    assert new_cw["effective_to"] is None

    # Detail exposes tariff_effective_from for active tariffs
    detail = await apt_router.api_apartment_detail(apt.id, user=landlord)
    assert detail["tariff_effective_from"]["cold_water"] == "2026-07-01"

    # 3. Submit historical readings for Oct 2025, Nov 2025, Oct 2026, Nov 2026
    r_oct25 = await read_router.api_submit_historical_readings(
        apt.id, HistoricalReadingsBody(year=2025, month=10, cold_water=110, t=1100), user=landlord
    )
    assert r_oct25["ok"] is True

    r_nov25 = await read_router.api_submit_historical_readings(
        apt.id, HistoricalReadingsBody(year=2025, month=11, cold_water=120, t=1250), user=landlord
    )
    assert r_nov25["ok"] is True

    # Replacing Nov 2025 without force_replace prompts confirmation
    r_dup = await read_router.api_submit_historical_readings(
        apt.id, HistoricalReadingsBody(year=2025, month=11, cold_water=122), user=landlord
    )
    assert r_dup["ok"] is False and r_dup["needs_confirm_replace"] is True

    # Decreasing below Oct 2025 triggers chronology warning unless overridden
    r_chr = await read_router.api_submit_historical_readings(
        apt.id, HistoricalReadingsBody(year=2025, month=11, cold_water=105, force_replace=True), user=landlord
    )
    assert r_chr["ok"] is False and r_chr["needs_confirm_chronology"] is True

    # Future month (Dec 2026) is rejected with 400
    with pytest.raises(HTTPException) as exc_fut:
        await read_router.api_submit_historical_readings(
            apt.id, HistoricalReadingsBody(year=2026, month=12, cold_water=150), user=landlord
        )
    assert exc_fut.value.status_code == 400

    # Tenant cannot submit historical readings
    with pytest.raises(HTTPException) as exc_t_hr:
        await read_router.api_submit_historical_readings(
            apt.id, HistoricalReadingsBody(year=2025, month=9, cold_water=105), user=tenant
        )
    assert exc_t_hr.value.status_code == 403

    await read_router.api_submit_historical_readings(
        apt.id, HistoricalReadingsBody(year=2026, month=10, cold_water=200, t=2000), user=landlord
    )
    await read_router.api_submit_historical_readings(
        apt.id, HistoricalReadingsBody(year=2026, month=11, cold_water=215, t=2200), user=landlord
    )

    # 4. GET /api/apartments/{id}/statistics returns multi-year series with historical tariffs applied!
    stats = await read_router.api_statistics(apt.id, user=tenant)
    assert stats["available_years"] == [2026, 2025]
    assert [r["id"] for r in stats["available_resources"]] == ["cold_water", "t"]

    # Nov 2025 uses 2025 historical tariffs (42 ₽ & 5 ₽): ХВС=10*42=420, T=150*5=750
    nov25 = stats["monthly"]["2025-11"]
    assert nov25["meters"]["cold_water"]["consumption"] == 10
    assert nov25["meters"]["cold_water"]["tariff"] == 42.0
    assert nov25["meters"]["cold_water"]["cost"] == 420
    assert nov25["meters"]["t"]["consumption"] == 150
    assert nov25["meters"]["t"]["cost"] == 750
    assert nov25["grand_total"] == 1170

    # Nov 2026 uses 2026 tariffs (50 ₽ & 6 ₽): ХВС=15*50=750, T=200*6=1200
    nov26 = stats["monthly"]["2026-11"]
    assert nov26["meters"]["cold_water"]["consumption"] == 15
    assert nov26["meters"]["cold_water"]["tariff"] == 50.0
    assert nov26["meters"]["cold_water"]["cost"] == 750
    assert nov26["meters"]["t"]["consumption"] == 200
    assert nov26["meters"]["t"]["cost"] == 1200
    assert nov26["grand_total"] == 1950


@pytest.mark.asyncio
async def test_edit_and_delete_archived_tariff_history_entries_and_permissions(temp_db, monkeypatch):
    fam_a = await crud.create_family("Семья Тарифы А")
    fam_b = await crud.create_family("Семья Тарифы Б")
    apt_a = await crud.create_apartment("10", fam_a.id, enabled_meters=["cold_water", "t"])
    apt_b = await crud.create_apartment("20", fam_b.id, enabled_meters=["cold_water"])

    await crud.get_or_create_user(201, name="Владелец А", role="landlord", family_id=fam_a.id)
    await crud.get_or_create_user(202, name="Владелец Б", role="landlord", family_id=fam_b.id)
    u_t, _ = await crud.get_or_create_user(301, name="Наниматель А", role="tenant", family_id=fam_a.id)
    await crud.link_user_to_apartment(apt_a.id, u_t.id, role="tenant")

    ll_a = WebAppUser(telegram_id=201, role="landlord", family_id=fam_a.id, name="Владелец А")
    ll_b = WebAppUser(telegram_id=202, role="landlord", family_id=fam_b.id, name="Владелец Б")
    tenant_a = WebAppUser(telegram_id=301, role="tenant", family_id=fam_a.id, name="Наниматель А")

    monkeypatch.setattr(apt_router, "local_today", lambda: datetime.date(2026, 11, 20))
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 11, 20))

    # Add two chronological tariffs for cold_water: Jan 2025 (40) and Jul 2026 (50)
    await apt_router.api_add_historical_tariffs(
        apt_a.id, HistoricalTariffsBody(year=2025, month=1, tariffs={"cold_water": "40"}), user=ll_a
    )
    await apt_router.api_add_historical_tariffs(
        apt_a.id, HistoricalTariffsBody(year=2026, month=7, tariffs={"cold_water": "50"}), user=ll_a
    )
    hist1 = await apt_router.api_tariff_history(apt_a.id, user=ll_a)
    rec_2025 = next(i for i in hist1["items"] if i["effective_year"] == 2025)
    rec_2026 = next(i for i in hist1["items"] if i["effective_year"] == 2026)

    # 1. Edit archived tariff rate & effective month (Jan 2025 -> Mar 2025, 43.5)
    upd = await apt_router.api_update_tariff_history_item(
        apt_a.id, rec_2025["id"], TariffEntryUpdateBody(year=2025, month=3, rate="43.5"), user=ll_a
    )
    assert upd["ok"] is True
    assert upd["item"]["rate"] == 43.5
    assert upd["item"]["effective_year"] == 2025 and upd["item"]["effective_month"] == 3

    # 2. Moving tariff onto a month that already has another record for the same resource -> 400
    with pytest.raises(HTTPException) as exc_dup:
        await apt_router.api_update_tariff_history_item(
            apt_a.id, rec_2025["id"], TariffEntryUpdateBody(year=2026, month=7, rate="44"), user=ll_a
        )
    assert exc_dup.value.status_code == 400

    # 3. Zero rate for non-sewerage meter -> 400
    with pytest.raises(HTTPException) as exc_zero:
        await apt_router.api_update_tariff_history_item(
            apt_a.id, rec_2025["id"], TariffEntryUpdateBody(year=2025, month=3, rate="0"), user=ll_a
        )
    assert exc_zero.value.status_code == 400

    # 4. Tenant and cross-family landlord are blocked (403)
    with pytest.raises(HTTPException) as exc_t:
        await apt_router.api_delete_tariff_history_item(apt_a.id, rec_2025["id"], user=tenant_a)
    assert exc_t.value.status_code == 403

    with pytest.raises(HTTPException) as exc_cross:
        await apt_router.api_update_tariff_history_item(
            apt_b.id, rec_2025["id"], TariffEntryUpdateBody(year=2025, month=3, rate="10"), user=ll_b
        )
    assert exc_cross.value.status_code == 404

    with pytest.raises(HTTPException) as exc_cross_del:
        await apt_router.api_delete_tariff_history_item(apt_a.id, rec_2025["id"], user=ll_b)
    assert exc_cross_del.value.status_code == 403

    # 5. Delete the 2026 tariff -> 2025 tariff becomes currently active (effective_to is None)
    del_res = await apt_router.api_delete_tariff_history_item(apt_a.id, rec_2026["id"], user=ll_a)
    assert del_res["ok"] is True and del_res["deleted_id"] == rec_2026["id"]

    hist2 = await apt_router.api_tariff_history(apt_a.id, user=ll_a)
    assert len(hist2["items"]) == 1
    assert hist2["items"][0]["id"] == rec_2025["id"]
    assert hist2["items"][0]["rate"] == 43.5
    assert hist2["items"][0]["effective_to"] is None


@pytest.mark.asyncio
async def test_tariff_history_sorts_active_tariffs_first_regardless_of_year(temp_db, monkeypatch):
    fam = await crud.create_family("Семья Сортировка Тарифов")
    apt = await crud.create_apartment(
        "75",
        fam.id,
        enabled_meters=["cold_water", "hot_water", "t1", "t2", "t3"],
    )
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    ll = WebAppUser(telegram_id=201, role="landlord", family_id=fam.id, name="Владелец")

    monkeypatch.setattr(apt_router, "local_today", lambda: datetime.date(2026, 12, 6))
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 12, 6))

    # Sewerage set in 2021 and never changed -> MUST stay in the active block at the top!
    await apt_router.api_add_historical_tariffs(
        apt.id, HistoricalTariffsBody(year=2021, month=1, tariffs={"sewerage": "1"}), user=ll
    )
    # 2024 archived electricity tariffs
    await apt_router.api_add_historical_tariffs(
        apt.id, HistoricalTariffsBody(year=2024, month=1, tariffs={"t1": "3.9", "t2": "3.9", "t3": "3.9"}), user=ll
    )
    # 2025 archived water & electricity tariffs
    await apt_router.api_add_historical_tariffs(
        apt.id,
        HistoricalTariffsBody(year=2025, month=1, tariffs={"cold_water": "59.8", "hot_water": "59.8", "t1": "4.5"}),
        user=ll,
    )
    # 2026 active tariffs for cold_water, hot_water, t1, t2, t3
    await apt_router.api_add_historical_tariffs(
        apt.id,
        HistoricalTariffsBody(
            year=2026,
            month=1,
            tariffs={"cold_water": "65", "hot_water": "68", "t1": "5.1", "t2": "4.2", "t3": "3.1"},
        ),
        user=ll,
    )
    # Future scheduled tariff for cold_water starting Jan 2027
    await apt_router.api_add_historical_tariffs(
        apt.id, HistoricalTariffsBody(year=2027, month=1, tariffs={"cold_water": "70"}), user=ll
    )

    hist = await apt_router.api_tariff_history(apt.id, user=ll)
    items = hist["items"]

    # First 6 entries MUST be all currently active tariffs (including 2021 sewerage!) in canonical order
    active_slice = items[:6]
    assert all(i["is_active"] is True and i["is_future"] is False for i in active_slice)
    assert [(i["tariff_type"], i["effective_year"]) for i in active_slice] == [
        ("cold_water", 2026),
        ("hot_water", 2026),
        ("sewerage", 2021),
        ("t1", 2026),
        ("t2", 2026),
        ("t3", 2026),
    ]
    # Active 2026 cold_water has effective_to pointing to Jan 2027 future tariff
    assert active_slice[0]["effective_to_year"] == 2027
    assert active_slice[0]["effective_to_month"] == 1

    # Next entry MUST be the scheduled 2027 future tariff
    assert items[6]["tariff_type"] == "cold_water"
    assert items[6]["effective_year"] == 2027
    assert items[6]["is_future"] is True
    assert items[6]["is_active"] is False

    # Remaining entries MUST be archived tariffs sorted newest-first, then canonical resource order
    archived_slice = items[7:]
    assert all(i["is_active"] is False and i["is_future"] is False for i in archived_slice)
    assert [(i["tariff_type"], i["effective_year"]) for i in archived_slice] == [
        ("cold_water", 2025),
        ("hot_water", 2025),
        ("t1", 2025),
        ("t1", 2024),
        ("t2", 2024),
        ("t3", 2024),
    ]


@pytest.mark.asyncio
async def test_housing_services_fixed_nonfixed_rounding_history_statistics_and_tenant_isolation(temp_db, monkeypatch):
    fam = await crud.create_family("Семья Капремонт")
    apt = await crud.create_apartment("88", fam.id, enabled_meters=["cold_water"])
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    u_t, _ = await crud.get_or_create_user(301, name="Наниматель", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    ll = WebAppUser(telegram_id=201, role="landlord", family_id=fam.id, name="Владелец")
    tenant = WebAppUser(telegram_id=301, role="tenant", family_id=fam.id, name="Наниматель")
    req = make_request()

    monkeypatch.setattr(apt_router, "local_today", lambda: datetime.date(2026, 11, 20))
    monkeypatch.setattr(read_router, "local_today", lambda: datetime.date(2026, 11, 20))
    monkeypatch.setattr(calculations, "local_today", lambda: datetime.date(2026, 11, 20))
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 11, 20))

    await operations.update_initial_readings_atomic(apt.id, {"cold_water": 100}, 201)
    await crud.set_tariff(apt.id, "cold_water", Decimal("50"), datetime.date(2026, 1, 1), 201)
    await read_router.api_submit_water(apt.id, WaterReadingBody(cold_water=110), req, user=ll)

    # 1. Configure housing services: kapremont fixed (1200.6 -> rounds to 1201), garbage non-fixed with guide (349.4 -> 349), UK disabled
    res_cfg = await apt_router.api_update_housing_services(
        apt.id,
        HousingServicesBody(
            kapremont_enabled=True,
            kapremont_fixed=True,
            kapremont_rate="1200.6",
            garbage_enabled=True,
            garbage_fixed=False,
            garbage_rate="349.4",
            management_company_enabled=False,
            management_company_fixed=True,
            effective_year=2026,
            effective_month=1,
        ),
        user=ll,
    )
    assert res_cfg["ok"] is True
    assert res_cfg["updated_tariffs"] == 2

    # Tenant cannot configure or submit housing services
    with pytest.raises(HTTPException) as exc_t_cfg:
        await apt_router.api_update_housing_services(
            apt.id, HousingServicesBody(effective_year=2026, effective_month=1), user=tenant
        )
    assert exc_t_cfg.value.status_code == 403
    with pytest.raises(HTTPException) as exc_t_sub:
        await read_router.api_submit_housing_services(
            apt.id, HousingChargeSubmitBody(garbage="400"), req, user=tenant
        )
    assert exc_t_sub.value.status_code == 403

    # 2. Cannot manually submit fixed kapremont
    with pytest.raises(HTTPException) as exc_fix:
        await read_router.api_submit_housing_services(
            apt.id, HousingChargeSubmitBody(kapremont="1500"), req, user=ll
        )
    assert exc_fix.value.status_code == 400

    # 3. Submit non-fixed garbage with rounding (380.5 -> 381)
    sub_g = await read_router.api_submit_housing_services(
        apt.id, HousingChargeSubmitBody(garbage="380.5"), req, user=ll
    )
    assert sub_g["ok"] is True
    assert sub_g["saved_amounts"]["garbage"] == 381

    # Duplicate submission in same month asks confirmation
    sub_dup = await read_router.api_submit_housing_services(
        apt.id, HousingChargeSubmitBody(garbage="390"), req, user=ll
    )
    assert sub_dup["ok"] is False and sub_dup["needs_confirm"] is True

    # 4. Landlord detail & statistics include housing services in grand_total: water(500) + kapremont(1201) + garbage(381) = 2082
    ll_detail = await apt_router.api_apartment_detail(apt.id, user=ll)
    assert ll_detail["housing_tariffs"]["kapremont"] == 1201
    assert ll_detail["housing_tariffs"]["garbage"] == 349
    assert ll_detail["billing"]["housing_services"]["kapremont"]["amount"] == 1201
    assert ll_detail["billing"]["housing_services"]["garbage"]["amount"] == 381
    assert ll_detail["billing"]["grand_total"] == 500 + 1201 + 381

    # 5. Tenant detail & statistics DO NOT include housing services (grand_total = 500 only)
    t_detail = await apt_router.api_apartment_detail(apt.id, user=tenant)
    assert t_detail["billing"]["housing_services"] == {}
    assert t_detail["billing"]["grand_total"] == 500
    t_stats = await read_router.api_statistics(apt.id, user=tenant)
    assert not any(r.get("is_service") for r in t_stats["available_resources"])
    assert t_stats["monthly"]["2026-11"]["grand_total"] == 500

    # Landlord statistics DO include housing services
    ll_stats = await read_router.api_statistics(apt.id, user=ll)
    assert any(r["id"] == "kapremont" and r.get("is_service") for r in ll_stats["available_resources"])
    assert ll_stats["monthly"]["2026-11"]["grand_total"] == 2082

    # 6. Tariff history separation by category (meters vs housing) + historical housing tariff
    await apt_router.api_add_historical_tariffs(
        apt.id, HistoricalTariffsBody(year=2025, month=1, tariffs={"kapremont": "1000"}), user=ll
    )
    m_hist = await apt_router.api_tariff_history(apt.id, category="meters", user=ll)
    h_hist = await apt_router.api_tariff_history(apt.id, category="housing", user=ll)
    assert all(i["tariff_type"] != "kapremont" for i in m_hist["items"])
    assert any(i["tariff_type"] == "kapremont" and i["effective_year"] == 2026 and i["is_active"] for i in h_hist["items"])
    assert any(i["tariff_type"] == "kapremont" and i["effective_year"] == 2025 and not i["is_active"] for i in h_hist["items"])


@pytest.mark.asyncio
async def test_consolidated_same_day_reminders_for_meters_and_housing_services(temp_db):
    fam = await crud.create_family("Семья Уведомления")
    apt = await crud.create_apartment("99", fam.id, enabled_meters=["cold_water"])
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    u_t, _ = await crud.get_or_create_user(301, name="Наниматель", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    await crud.update_apartment(
        apt.id,
        water_submission_day=20,
        kapremont_enabled=True,
        kapremont_fixed=True,
        kapremont_submission_day=20,
        garbage_enabled=True,
        garbage_fixed=False,
        garbage_submission_day=20,
    )

    bot = DummyBot()
    await scheduler.check_meter_reminders(bot, today=datetime.date(2026, 11, 20))

    # Owner gets EXACTLY ONE combined message listing water + fixed kapremont + non-fixed garbage
    owner_msgs = [m for m in bot.sent if m["chat_id"] == 201]
    assert len(owner_msgs) == 1
    assert "водомеров" in owner_msgs[0]["text"]
    assert "Капремонт" in owner_msgs[0]["text"]
    assert "Вывоз мусора" in owner_msgs[0]["text"]

    # Tenant gets EXACTLY ONE message ONLY about water (NO kapremont / garbage!)
    tenant_msgs = [m for m in bot.sent if m["chat_id"] == 301]
    assert len(tenant_msgs) == 1
    assert "водомеров" in tenant_msgs[0]["text"]
    assert "Капремонт" not in tenant_msgs[0]["text"]
    assert "Вывоз мусора" not in tenant_msgs[0]["text"]


@pytest.mark.asyncio
async def test_historical_readings_supports_housing_services_and_history_months(temp_db, monkeypatch):
    fam = await crud.create_family("Семья Исторические Услуги")
    apt = await crud.create_apartment("123", fam.id, enabled_meters=["cold_water"])
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    u_t, _ = await crud.get_or_create_user(301, name="Наниматель", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    ll = WebAppUser(telegram_id=201, role="landlord", family_id=fam.id, name="Владелец")
    tenant = WebAppUser(telegram_id=301, role="tenant", family_id=fam.id, name="Наниматель")

    monkeypatch.setattr(apt_router, "local_today", lambda: datetime.date(2026, 12, 7))
    monkeypatch.setattr(read_router, "local_today", lambda: datetime.date(2026, 12, 7))
    monkeypatch.setattr(calculations, "local_today", lambda: datetime.date(2026, 12, 7))
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 12, 7))

    # Enable kapremont (FIXED), garbage (NON-FIXED), management_company (NON-FIXED)
    await apt_router.api_update_housing_services(
        apt.id,
        HousingServicesBody(
            kapremont_enabled=True,
            kapremont_fixed=True,
            kapremont_rate="1000",
            garbage_enabled=True,
            garbage_fixed=False,
            garbage_rate="300",
            management_company_enabled=True,
            management_company_fixed=False,
            management_company_rate="2500",
            effective_year=2026,
            effective_month=1,
        ),
        user=ll,
    )

    # 1. Fixed service (kapremont) MUST appear in housing tariff history; non-fixed (garbage, UK) MUST NOT!
    h_hist = await apt_router.api_tariff_history(apt.id, category="housing", user=ll)
    h_types = {i["tariff_type"] for i in h_hist["items"]}
    assert h_types == {"kapremont"}

    # Adding a historical tariff for non-fixed garbage is rejected with 400
    with pytest.raises(HTTPException) as exc_nf_th:
        await apt_router.api_add_historical_tariffs(
            apt.id,
            HistoricalTariffsBody(year=2025, month=1, tariffs={"garbage": "280"}),
            user=ll,
        )
    assert exc_nf_th.value.status_code == 400

    # Adding a historical tariff for fixed kapremont succeeds
    ok_fix_th = await apt_router.api_add_historical_tariffs(
        apt.id,
        HistoricalTariffsBody(year=2025, month=1, tariffs={"kapremont": "950"}),
        user=ll,
    )
    assert ok_fix_th["ok"] is True

    # 2. Fixed service (kapremont) MUST BE REJECTED in "История показаний" (api_submit_historical_readings)
    with pytest.raises(HTTPException) as exc_fix_hr:
        await read_router.api_submit_historical_readings(
            apt.id,
            HistoricalReadingsBody(year=2025, month=8, kapremont="950"),
            user=ll,
        )
    assert exc_fix_hr.value.status_code == 400

    # 3. Submit ONLY non-fixed historical housing service costs for Aug 2025 with rounding
    r_aug = await read_router.api_submit_historical_readings(
        apt.id,
        HistoricalReadingsBody(
            year=2025,
            month=8,
            garbage="280.4",
            management_company="2350.5",
        ),
        user=ll,
    )
    assert r_aug["ok"] is True
    assert r_aug["saved_count"] == 2
    hs_aug = r_aug["billing"]["housing_services"]
    assert hs_aug["kapremont"]["amount"] == 950 and hs_aug["kapremont"]["from_charge"] is False
    assert hs_aug["garbage"]["amount"] == 280 and hs_aug["garbage"]["from_charge"] is True
    assert hs_aug["management_company"]["amount"] == 2351 and hs_aug["management_company"]["from_charge"] is True
    assert r_aug["billing"]["grand_total"] == 950 + 280 + 2351

    # 4. Duplicate historical housing cost for same month prompts confirmation, then replaces with force_replace=True
    r_dup = await read_router.api_submit_historical_readings(
        apt.id,
        HistoricalReadingsBody(year=2025, month=8, management_company="2400"),
        user=ll,
    )
    assert r_dup["ok"] is False and r_dup["needs_confirm_replace"] is True
    assert "management_company" in r_dup["existing_services"]

    r_rep = await read_router.api_submit_historical_readings(
        apt.id,
        HistoricalReadingsBody(year=2025, month=8, management_company="2400", force_replace=True),
        user=ll,
    )
    assert r_rep["ok"] is True
    assert r_rep["billing"]["housing_services"]["management_company"]["amount"] == 2400

    # 5. Landlord api_history includes Aug 2025 in months; tenant api_history does NOT leak service-only month
    ll_hist = await read_router.api_history(apt.id, year=2025, month=8, user=ll)
    assert {"year": 2025, "month": 8} in ll_hist["months"]
    assert ll_hist["billing"]["housing_services"]["management_company"]["amount"] == 2400

    t_hist = await read_router.api_history(apt.id, year=2025, month=8, user=tenant)
    assert {"year": 2025, "month": 8} not in t_hist["months"]
    assert t_hist["billing"]["housing_services"] == {}

    # 6. Submitting a disabled service is rejected with 400
    await apt_router.api_update_housing_services(
        apt.id,
        HousingServicesBody(
            kapremont_enabled=True,
            kapremont_fixed=True,
            garbage_enabled=False,
            garbage_fixed=False,
            management_company_enabled=True,
            management_company_fixed=False,
            effective_year=2026,
            effective_month=1,
        ),
        user=ll,
    )
    with pytest.raises(HTTPException) as exc_dis:
        await read_router.api_submit_historical_readings(
            apt.id,
            HistoricalReadingsBody(year=2025, month=9, garbage="300"),
            user=ll,
        )
    assert exc_dis.value.status_code == 400

    # 7. Statistics includes Aug 2025 with the exact historical housing amounts
    ll_stats = await read_router.api_statistics(apt.id, user=ll)
    assert "2025-8" in ll_stats["monthly"]
    assert ll_stats["monthly"]["2025-8"]["housing_services"]["management_company"]["amount"] == 2400


@pytest.mark.asyncio
async def test_auto_versioning_sha256_mtime_bump_and_api_me(temp_db, tmp_path):
    import json as _json
    import os as _os
    from services import versioning

    proj = tmp_path / "proj"
    sub = proj / "sub"
    sub.mkdir(parents=True)
    f1 = proj / "main.py"
    f2 = sub / "helper.py"
    f1.write_text("print('v1')\n", encoding="utf-8")
    f2.write_text("x = 1\n", encoding="utf-8")

    # Set deterministic mtime = 07.12.2026 12:00 UTC+5
    tz5 = datetime.timezone(datetime.timedelta(hours=5))
    t1 = datetime.datetime(2026, 12, 7, 12, 0, tzinfo=tz5).timestamp()
    _os.utime(f1, (t1, t1))
    _os.utime(f2, (t1, t1))

    state_file = proj / ".version_state.json"

    # 1. First run creates .version_state.json with build 8 (1.5.8) and date 07.12.2026
    v1 = versioning.compute_project_version(project_root=proj, state_file=state_file, tz=tz5)
    assert v1["build"] == 8
    assert v1["version"] == "1.5.8"
    assert v1["date"] == "07.12.2026"
    assert v1["label"] == "Last update 07.12.2026, ver.1.5.8"
    saved = _json.loads(state_file.read_text(encoding="utf-8"))
    assert saved["build"] == 8 and saved["date"] == "07.12.2026" and len(saved["hash"]) == 64

    # 2. Restart without .py changes keeps exact same build & date (even if non-.py file changes)
    (proj / "README.md").write_text("docs\n", encoding="utf-8")
    v2 = versioning.compute_project_version(project_root=proj, state_file=state_file, tz=tz5)
    assert v2["build"] == 8
    assert v2["date"] == "07.12.2026"
    assert v2["hash"] == v1["hash"]

    # 3. Updating any .py file increments build +1 and updates date from latest mtime
    f2.write_text("x = 2\n", encoding="utf-8")
    t2 = datetime.datetime(2026, 12, 10, 15, 30, tzinfo=tz5).timestamp()
    _os.utime(f2, (t2, t2))
    v3 = versioning.compute_project_version(project_root=proj, state_file=state_file, tz=tz5)
    assert v3["build"] == 9
    assert v3["version"] == "1.5.9"
    assert v3["date"] == "10.12.2026"
    assert v3["label"] == "Last update 10.12.2026, ver.1.5.9"

    # 4. api_me exposes version_label in app_info
    admin = WebAppUser(telegram_id=100, role="admin", family_id=None, name="Admin")
    me = await apt_router.api_me(user=admin)
    assert me["app_info"]["version"].startswith("1.5.")
    assert me["app_info"]["version_label"].startswith("Last update ")


@pytest.mark.asyncio
async def test_housing_service_heating_fixed_nonfixed_history_stats_reminders_and_tenant_isolation(temp_db, monkeypatch):
    fam = await crud.create_family("Семья Теплофикация")
    apt = await crud.create_apartment("105", fam.id, enabled_meters=["cold_water"])
    await crud.get_or_create_user(201, name="Владелец", role="landlord", family_id=fam.id)
    u_t, _ = await crud.get_or_create_user(301, name="Наниматель", role="tenant", family_id=fam.id)
    await crud.link_user_to_apartment(apt.id, u_t.id, role="tenant")

    ll = WebAppUser(telegram_id=201, role="landlord", family_id=fam.id, name="Владелец")
    tenant = WebAppUser(telegram_id=301, role="tenant", family_id=fam.id, name="Наниматель")
    req = make_request()

    monkeypatch.setattr(apt_router, "local_today", lambda: datetime.date(2026, 12, 10))
    monkeypatch.setattr(read_router, "local_today", lambda: datetime.date(2026, 12, 10))
    monkeypatch.setattr(calculations, "local_today", lambda: datetime.date(2026, 12, 10))
    monkeypatch.setattr(config, "local_today", lambda: datetime.date(2026, 12, 10))

    # 1. Fixed heating (3200.6 -> 3201) + historical fixed tariff (2900 in 2025)
    cfg_fix = await apt_router.api_update_housing_services(
        apt.id,
        HousingServicesBody(
            heating_enabled=True,
            heating_fixed=True,
            heating_rate="3200.6",
            effective_year=2026,
            effective_month=1,
        ),
        user=ll,
    )
    assert cfg_fix["ok"] is True and cfg_fix["updated_tariffs"] == 1

    # Fixed heating appears in housing tariff history and accepts past tariffs
    ok_th = await apt_router.api_add_historical_tariffs(
        apt.id,
        HistoricalTariffsBody(year=2025, month=1, tariffs={"heating": "2899.5"}),
        user=ll,
    )
    assert ok_th["ok"] is True
    h_hist = await apt_router.api_tariff_history(apt.id, category="housing", user=ll)
    heat_items = [i for i in h_hist["items"] if i["tariff_type"] == "heating"]
    assert len(heat_items) == 2
    assert heat_items[0]["is_active"] is True and heat_items[0]["rate"] == 3201.0
    assert heat_items[1]["is_active"] is False and heat_items[1]["rate"] == 2900.0

    # Fixed heating is rejected in manual submit and in "История показаний"
    with pytest.raises(HTTPException) as exc_fix_sub:
        await read_router.api_submit_housing_services(
            apt.id, HousingChargeSubmitBody(heating="3300"), req, user=ll
        )
    assert exc_fix_sub.value.status_code == 400
    with pytest.raises(HTTPException) as exc_fix_hr:
        await read_router.api_submit_historical_readings(
            apt.id, HistoricalReadingsBody(year=2025, month=11, heating="2950"), user=ll
        )
    assert exc_fix_hr.value.status_code == 400

    # 2. Switch heating to non-fixed (with reference 3201): disappears from housing tariff history,
    # accepts manual submit & historical readings
    await apt_router.api_update_housing_services(
        apt.id,
        HousingServicesBody(
            heating_enabled=True,
            heating_fixed=False,
            heating_rate="3201",
            effective_year=2026,
            effective_month=1,
        ),
        user=ll,
    )
    h_hist_nf = await apt_router.api_tariff_history(apt.id, category="housing", user=ll)
    assert h_hist_nf["items"] == []

    sub_cur = await read_router.api_submit_housing_services(
        apt.id, HousingChargeSubmitBody(heating="3450.4"), req, user=ll
    )
    assert sub_cur["ok"] is True and sub_cur["saved_amounts"]["heating"] == 3450

    sub_old = await read_router.api_submit_historical_readings(
        apt.id, HistoricalReadingsBody(year=2026, month=10, heating="2750.5"), user=ll
    )
    assert sub_old["ok"] is True
    assert sub_old["billing"]["housing_services"]["heating"]["amount"] == 2751

    # 3. Landlord detail & statistics include heating; tenant does NOT see heating
    ll_detail = await apt_router.api_apartment_detail(apt.id, user=ll)
    assert ll_detail["apartment"]["heating_enabled"] is True
    assert ll_detail["apartment"]["heating_fixed"] is False
    assert ll_detail["billing"]["housing_services"]["heating"]["amount"] == 3450
    assert ll_detail["billing"]["grand_total"] == 3450

    ll_stats = await read_router.api_statistics(apt.id, user=ll)
    assert any(r["id"] == "heating" and r.get("is_service") for r in ll_stats["available_resources"])
    assert ll_stats["monthly"]["2026-10"]["housing_services"]["heating"]["amount"] == 2751

    t_detail = await apt_router.api_apartment_detail(apt.id, user=tenant)
    assert t_detail["billing"]["housing_services"] == {}
    assert t_detail["billing"]["grand_total"] == 0
    t_stats = await read_router.api_statistics(apt.id, user=tenant)
    assert not any(r["id"] == "heating" for r in t_stats["available_resources"])

    # 4. Submission day & consolidated same-day reminder (owner gets water + heating, tenant only water)
    await apt_router.api_update_settings(
        apt.id,
        ApartmentSettingsBody(water_submission_day=15, heating_submission_day=15),
        user=ll,
    )
    # Use a month where heating has no charge yet (Nov 2026)
    bot = DummyBot()
    await scheduler.check_meter_reminders(bot, today=datetime.date(2026, 11, 15))
    owner_msgs = [m for m in bot.sent if m["chat_id"] == 201]
    tenant_msgs = [m for m in bot.sent if m["chat_id"] == 301]
    assert len(owner_msgs) == 1
    assert "водомеров" in owner_msgs[0]["text"]
    assert "Теплофикация" in owner_msgs[0]["text"]
    assert len(tenant_msgs) == 1
    assert "водомеров" in tenant_msgs[0]["text"]
    assert "Теплофикация" not in tenant_msgs[0]["text"]
