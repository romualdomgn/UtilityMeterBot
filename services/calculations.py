"""Calendar-month consumption, meter replacement continuity, and historical-tariff billing calculations."""

from __future__ import annotations

import calendar
import datetime
from dataclasses import dataclass, field
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import and_, desc, select

from config import local_today
from database import crud
from database.models import (
    ALL_METERS,
    ALL_EXTENDED_TARIFF_TYPES,
    ALL_HOUSING_SERVICES,
    ALL_TARIFF_TYPES,
    Apartment,
    ELECTRICITY_METERS,
    GAS_METERS,
    IRRIGATION_METERS,
    IRRIGATION_MODE_AFTER_COLD,
    IRRIGATION_MODE_PARALLEL,
    InitialReading,
    METER_LABELS,
    METER_UNITS,
    MeterReading,
    MeterReplacement,
    SEWERAGE_TARIFF,
    HOUSING_SERVICE_LABELS,
    HOUSING_SERVICE_SHORT_LABELS,
    ServiceCharge,
    TARIFF_LABELS,
    Tariff,
    WATER_METERS,
    get_apartment_enabled_meters,
    get_apartment_housing_services,
    get_apartment_irrigation_mode,
)

MONTH_NAMES_RU = {
    1: "Январь", 2: "Февраль", 3: "Март", 4: "Апрель",
    5: "Май", 6: "Июнь", 7: "Июль", 8: "Август",
    9: "Сентябрь", 10: "Октябрь", 11: "Ноябрь", 12: "Декабрь",
}


def fmt_date(dt: datetime.date | None) -> str:
    return dt.strftime("%d.%m.%Y") if dt else "—"


def fmt_num(val: int | float | Decimal) -> str:
    if isinstance(val, int):
        return f"{val:,}".replace(",", " ")
    raw = str(val)
    if "." in raw:
        int_part, frac_part = raw.split(".", 1)
        return f"{int(int_part):,}".replace(",", " ") + "." + frac_part
    return f"{int(raw):,}".replace(",", " ")


def _round_to_rubles(amount: Decimal) -> int:
    return int(amount.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


@dataclass
class MeterResult:
    meter_type: str
    previous: int | None
    current: int | None
    consumption: int
    tariff: Decimal | None
    cost: int
    has_base: bool = True
    has_tariff: bool = True
    submitted: bool = True
    replaced: bool = False

    def to_dict(self) -> dict:
        return {
            "meter_type": self.meter_type,
            "label": TARIFF_LABELS.get(self.meter_type, self.meter_type),
            "unit": METER_UNITS.get(self.meter_type, "м³" if self.meter_type == SEWERAGE_TARIFF else ""),
            "previous": self.previous,
            "current": self.current,
            "consumption": self.consumption,
            "tariff": float(self.tariff) if self.tariff is not None else None,
            "cost": self.cost,
            "has_base": self.has_base,
            "has_tariff": self.has_tariff,
            "submitted": self.submitted,
            "replaced": self.replaced,
        }


@dataclass
class HousingServiceResult:
    service_type: str
    label: str
    short_label: str
    fixed: bool
    reference_amount: int | None
    amount: int
    submitted: bool
    from_charge: bool = False

    def to_dict(self) -> dict:
        return {
            "service_type": self.service_type,
            "label": self.label,
            "short_label": self.short_label,
            "fixed": self.fixed,
            "reference_amount": self.reference_amount,
            "amount": self.amount,
            "cost": self.amount,
            "submitted": self.submitted,
            "from_charge": self.from_charge,
        }


@dataclass
class BillingResult:
    apartment_id: int
    period_label: str
    meters: dict[str, MeterResult] = field(default_factory=dict)
    sewerage: MeterResult | None = None
    housing_services: dict[str, HousingServiceResult] = field(default_factory=dict)
    irrigation_mode: str = IRRIGATION_MODE_PARALLEL
    irrigation_exceeds_cold: bool = False

    @property
    def water_consumption_total(self) -> int:
        return sum(self.meters[m].consumption for m in WATER_METERS if m in self.meters)

    @property
    def water_total(self) -> int:
        return sum(self.meters[m].cost for m in WATER_METERS if m in self.meters)

    @property
    def sewerage_consumption_total(self) -> int:
        return self.sewerage.consumption if self.sewerage else 0

    @property
    def sewerage_total(self) -> int:
        return self.sewerage.cost if self.sewerage else 0

    @property
    def irrigation_consumption_total(self) -> int:
        return sum(self.meters[m].consumption for m in IRRIGATION_METERS if m in self.meters)

    @property
    def irrigation_total(self) -> int:
        return sum(self.meters[m].cost for m in IRRIGATION_METERS if m in self.meters)

    @property
    def electricity_consumption_total(self) -> int:
        return sum(self.meters[m].consumption for m in ELECTRICITY_METERS if m in self.meters)

    @property
    def electricity_total(self) -> int:
        return sum(self.meters[m].cost for m in ELECTRICITY_METERS if m in self.meters)

    @property
    def gas_consumption_total(self) -> int:
        return sum(self.meters[m].consumption for m in GAS_METERS if m in self.meters)

    @property
    def gas_total(self) -> int:
        return sum(self.meters[m].cost for m in GAS_METERS if m in self.meters)

    @property
    def housing_services_total(self) -> int:
        return sum(s.amount for s in self.housing_services.values())

    @property
    def meters_grand_total(self) -> int:
        return (
            self.water_total
            + self.sewerage_total
            + self.irrigation_total
            + self.electricity_total
            + self.gas_total
        )

    @property
    def grand_total(self) -> int:
        return self.meters_grand_total + self.housing_services_total

    @property
    def incomplete_reasons(self) -> list[str]:
        reasons: list[str] = []
        if not self.meters:
            return reasons
        if any(not m.submitted for m in self.meters.values()):
            reasons.append("не все показания поданы")
        if any(m.submitted and not m.has_base for m in self.meters.values()):
            reasons.append("не задано начальное показание")
        if any(m.submitted and m.has_base and not m.has_tariff for m in self.meters.values()):
            reasons.append("не задан тариф")
        if self.irrigation_exceeds_cold:
            reasons.append("полив превышает расход ХВС")
        return reasons

    @property
    def is_complete(self) -> bool:
        return bool(self.meters) and not self.incomplete_reasons

    def to_dict(self) -> dict:
        return {
            "apartment_id": self.apartment_id,
            "period_label": self.period_label,
            "meters": {k: v.to_dict() for k, v in self.meters.items()},
            "sewerage": self.sewerage.to_dict() if self.sewerage else None,
            "irrigation_mode": self.irrigation_mode,
            "water_consumption_total": self.water_consumption_total,
            "water_total": self.water_total,
            "sewerage_consumption_total": self.sewerage_consumption_total,
            "sewerage_total": self.sewerage_total,
            "irrigation_consumption_total": self.irrigation_consumption_total,
            "irrigation_total": self.irrigation_total,
            "electricity_consumption_total": self.electricity_consumption_total,
            "electricity_total": self.electricity_total,
            "gas_consumption_total": self.gas_consumption_total,
            "gas_total": self.gas_total,
            "housing_services": {k: v.to_dict() for k, v in self.housing_services.items()},
            "housing_services_total": self.housing_services_total,
            "meters_grand_total": self.meters_grand_total,
            "grand_total": self.grand_total,
            "is_complete": self.is_complete,
            "incomplete_reasons": self.incomplete_reasons,
        }


def sanitize_billing_for_tenant(billing_dict: dict) -> dict:
    """MEDIUM-01: strip tariffs, sewerage financials, and monetary totals from API payloads for tenants."""
    clean_meters: dict[str, dict] = {}
    has_unsubmitted = False
    has_missing_base = False
    for mt, m in (billing_dict.get("meters") or {}).items():
        cm = {
            "meter_type": m["meter_type"],
            "label": m["label"],
            "unit": m["unit"],
            "previous": m["previous"],
            "current": m["current"],
            "consumption": m["consumption"],
            "has_base": m["has_base"],
            "submitted": m["submitted"],
            "replaced": m.get("replaced", False),
        }
        if not cm["submitted"]:
            has_unsubmitted = True
        elif not cm["has_base"]:
            has_missing_base = True
        clean_meters[mt] = cm

    reasons: list[str] = []
    if has_unsubmitted:
        reasons.append("не все показания поданы")
    if has_missing_base:
        reasons.append("не задано начальное показание")
    if "полив превышает расход ХВС" in (billing_dict.get("incomplete_reasons") or []):
        reasons.append("полив превышает расход ХВС")

    return {
        "apartment_id": billing_dict["apartment_id"],
        "period_label": billing_dict["period_label"],
        "meters": clean_meters,
        "irrigation_mode": billing_dict.get("irrigation_mode", IRRIGATION_MODE_PARALLEL),
        "water_consumption_total": billing_dict.get("water_consumption_total", 0),
        "irrigation_consumption_total": billing_dict.get("irrigation_consumption_total", 0),
        "electricity_consumption_total": billing_dict.get("electricity_consumption_total", 0),
        "gas_consumption_total": billing_dict.get("gas_consumption_total", 0),
        "is_complete": bool(clean_meters) and not reasons,
        "incomplete_reasons": reasons,
    }


async def get_prev_value(apartment_id: int, meter_type: str) -> int | None:
    latest = await crud.get_latest_reading(apartment_id, meter_type)
    if latest:
        return latest.value
    initial = await crud.get_initial_reading(apartment_id, meter_type)
    return initial.value if initial else None


async def _read_billing_snapshot_in_session(
    s,
    apartment_id: int,
    target_year: int,
    target_month: int,
    tariff_date: datetime.date,
    include_month_rows: bool,
):
    """P2-10: load apartment, tariffs, initials, readings, and replacements from one consistent read transaction."""
    first_day = datetime.date(target_year, target_month, 1)
    next_month = (
        datetime.date(target_year + 1, 1, 1)
        if target_month == 12
        else datetime.date(target_year, target_month + 1, 1)
    )

    apt = await s.get(Apartment, apartment_id)

    tariffs: dict[str, Tariff | None] = {mt: None for mt in ALL_EXTENDED_TARIFF_TYPES}
    res_t = await s.execute(
        select(Tariff)
        .where(Tariff.apartment_id == apartment_id, Tariff.effective_from <= tariff_date)
        .order_by(desc(Tariff.effective_from), desc(Tariff.id))
    )
    for row in res_t.scalars().all():
        if row.tariff_type in tariffs and tariffs[row.tariff_type] is None:
            tariffs[row.tariff_type] = row

    initials: dict[str, int | None] = {mt: None for mt in ALL_METERS}
    res_i = await s.execute(select(InitialReading).where(InitialReading.apartment_id == apartment_id))
    for r in res_i.scalars().all():
        if r.meter_type in initials:
            initials[r.meter_type] = r.value

    month_readings: list[MeterReading] = []
    month_replacements: list[MeterReplacement] = []
    latest_before: dict[str, MeterReading] = {}
    latest_any: dict[str, MeterReading] = {}

    if include_month_rows:
        res_mr = await s.execute(
            select(MeterReading)
            .where(
                and_(
                    MeterReading.apartment_id == apartment_id,
                    MeterReading.reading_date >= first_day,
                    MeterReading.reading_date < next_month,
                )
            )
            .order_by(desc(MeterReading.reading_date), desc(MeterReading.id))
        )
        month_readings = list(res_mr.scalars().all())

        res_rep = await s.execute(
            select(MeterReplacement)
            .where(
                MeterReplacement.apartment_id == apartment_id,
                MeterReplacement.replacement_date >= first_day,
                MeterReplacement.replacement_date < next_month,
            )
            .order_by(MeterReplacement.replacement_date, MeterReplacement.id)
        )
        month_replacements = list(res_rep.scalars().all())

        res_before = await s.execute(
            select(MeterReading)
            .where(
                MeterReading.apartment_id == apartment_id,
                MeterReading.reading_date < first_day,
            )
            .order_by(desc(MeterReading.reading_date), desc(MeterReading.id))
        )
        for r in res_before.scalars().all():
            if r.meter_type not in latest_before:
                latest_before[r.meter_type] = r
    else:
        res_all = await s.execute(
            select(MeterReading)
            .where(MeterReading.apartment_id == apartment_id)
            .order_by(desc(MeterReading.reading_date), desc(MeterReading.id))
        )
        for r in res_all.scalars().all():
            if r.meter_type not in latest_any:
                latest_any[r.meter_type] = r

    month_service_charges: dict[str, ServiceCharge] = {}
    if include_month_rows:
        res_sc = await s.execute(
            select(ServiceCharge)
            .where(
                and_(
                    ServiceCharge.apartment_id == apartment_id,
                    ServiceCharge.charge_date >= first_day,
                    ServiceCharge.charge_date < next_month,
                )
            )
            .order_by(desc(ServiceCharge.charge_date), desc(ServiceCharge.id))
        )
        for sc in res_sc.scalars().all():
            if sc.service_type not in month_service_charges:
                month_service_charges[sc.service_type] = sc

    return apt, tariffs, initials, month_readings, month_replacements, latest_before, latest_any, month_service_charges


async def get_month_base_info(
    apartment_id: int,
    year: int | None = None,
    month: int | None = None,
) -> dict[str, dict]:
    """HIGH-01 & P2-10: per-meter calendar month baseline and replacement offset in a single read session."""
    today = local_today()
    target_year = year or today.year
    target_month = month or today.month

    async with crud.UnitOfWork() as s:
        apt, _, initials, month_readings, month_replacements, latest_before, _, _ = (
            await _read_billing_snapshot_in_session(
                s, apartment_id, target_year, target_month, today, include_month_rows=True
            )
        )

    enabled = get_apartment_enabled_meters(apt)
    reps_by_mt: dict[str, list] = {}
    for rep in month_replacements:
        reps_by_mt.setdefault(rep.meter_type, []).append(rep)

    has_normal_in_month: set[str] = {
        r.meter_type for r in month_readings if not getattr(r, "is_replacement_init", False)
    }

    info: dict[str, dict] = {}
    for mt in enabled:
        prev_rec = latest_before.get(mt)
        base_before = prev_rec.value if prev_rec else initials.get(mt)
        reps = reps_by_mt.get(mt, [])
        if reps:
            offset = 0
            if base_before is not None:
                offset += max(0, reps[0].old_final_value - base_before)
            for idx in range(1, len(reps)):
                offset += max(0, reps[idx].old_final_value - reps[idx - 1].new_initial_value)
            info[mt] = {
                "month_base": reps[-1].new_initial_value,
                "replacement_offset": offset,
                "replaced_this_month": True,
                "submitted_this_month": mt in has_normal_in_month,
            }
        else:
            info[mt] = {
                "month_base": base_before,
                "replacement_offset": 0,
                "replaced_this_month": False,
                "submitted_this_month": mt in has_normal_in_month,
            }
    return info


async def calculate_billing(
    apartment_id: int,
    current_readings: dict[str, int] | None = None,
    year: int | None = None,
    month: int | None = None,
    include_housing_services: bool = True,
) -> BillingResult:
    today = local_today()
    target_year = year or today.year
    target_month = month or today.month
    last_day = calendar.monthrange(target_year, target_month)[1]
    end_of_month = datetime.date(target_year, target_month, last_day)

    period_label = f"{MONTH_NAMES_RU.get(target_month, target_month)} {target_year}"
    tariff_date = today if current_readings is not None else end_of_month

    async with crud.UnitOfWork() as s:
        apt, tariffs, initials, month_readings, month_replacements, latest_before, latest_any, month_service_charges = (
            await _read_billing_snapshot_in_session(
                s,
                apartment_id,
                target_year,
                target_month,
                tariff_date,
                include_month_rows=(current_readings is None),
            )
        )

    enabled_set = set(get_apartment_enabled_meters(apt))
    irrigation_mode = get_apartment_irrigation_mode(apt)

    latest_in_month: dict[str, int] = {}
    readings_by_mt: dict[str, list] = {}
    reps_by_mt: dict[str, list] = {}
    if current_readings is None:
        for r in month_readings:
            readings_by_mt.setdefault(r.meter_type, []).append(r)
            if not getattr(r, "is_replacement_init", False) and r.meter_type not in latest_in_month:
                latest_in_month[r.meter_type] = r.value
        for rep in month_replacements:
            reps_by_mt.setdefault(rep.meter_type, []).append(rep)

    res = BillingResult(
        apartment_id=apartment_id,
        period_label=period_label,
        irrigation_mode=irrigation_mode,
    )

    for mt in ALL_METERS:
        if current_readings is not None:
            if mt not in current_readings:
                continue
        else:
            if mt not in enabled_set and mt not in latest_in_month and mt not in reps_by_mt:
                continue

        is_irrigation_after_cold = (
            mt in IRRIGATION_METERS and irrigation_mode == IRRIGATION_MODE_AFTER_COLD
        )
        if is_irrigation_after_cold:
            has_tariff = True
            rate = None
        else:
            tariff_obj = tariffs.get(mt)
            has_tariff = tariff_obj is not None
            rate = Decimal(tariff_obj.rate) if has_tariff else None
        init_val = initials.get(mt)
        replaced = False

        if current_readings is not None:
            latest_rec = latest_any.get(mt)
            prev_val = latest_rec.value if latest_rec is not None else init_val
            curr_val: int | None = current_readings[mt]
            submitted = True
            has_base = prev_val is not None
            if has_base and curr_val is not None and prev_val is not None:
                consumption = max(0, curr_val - prev_val)
            else:
                consumption = 0
        else:
            prev_rec = latest_before.get(mt)
            prev_val = prev_rec.value if prev_rec else init_val
            reps = reps_by_mt.get(mt, [])
            if reps:
                replaced = True
                total_cons = 0
                has_any_base = prev_val is not None
                if prev_val is not None:
                    total_cons += max(0, reps[0].old_final_value - prev_val)
                for idx in range(1, len(reps)):
                    total_cons += max(0, reps[idx].old_final_value - reps[idx - 1].new_initial_value)
                    has_any_base = True

                last_rep = reps[-1]
                mt_rows = readings_by_mt.get(mt, [])
                latest_after = None
                for r in mt_rows:
                    if getattr(r, "is_replacement_init", False):
                        continue
                    if last_rep.init_reading_id is not None:
                        if r.id > last_rep.init_reading_id:
                            latest_after = r
                            break
                    elif r.reading_date >= last_rep.replacement_date:
                        latest_after = r
                        break

                if latest_after is not None:
                    total_cons += max(0, latest_after.value - last_rep.new_initial_value)
                    curr_val = latest_after.value
                    has_any_base = True
                else:
                    curr_val = last_rep.new_initial_value

                consumption = total_cons
                submitted = True
                has_base = has_any_base
                if prev_val is None:
                    prev_val = last_rep.new_initial_value
            else:
                curr_val = latest_in_month.get(mt)
                submitted = curr_val is not None
                has_base = prev_val is not None
                if submitted and has_base and curr_val is not None and prev_val is not None:
                    consumption = max(0, curr_val - prev_val)
                else:
                    consumption = 0

        if submitted and has_base:
            if is_irrigation_after_cold:
                cost = 0
            else:
                cost = _round_to_rubles(Decimal(consumption) * rate) if (has_tariff and rate is not None) else 0
        else:
            cost = 0

        res.meters[mt] = MeterResult(
            meter_type=mt,
            previous=prev_val,
            current=curr_val,
            consumption=consumption,
            tariff=rate,
            cost=cost,
            has_base=has_base,
            has_tariff=has_tariff,
            submitted=submitted,
            replaced=replaced,
        )

    # P2-08: detect impossible irrigation > cold_water volume in after_cold mode & never deduct excess from ГВС
    cold_m = res.meters.get("cold_water")
    hot_m = res.meters.get("hot_water")
    irr_m = res.meters.get("irrigation")
    cold_ready = bool(cold_m and cold_m.submitted and cold_m.has_base)
    irr_ready = bool(irr_m and irr_m.submitted and irr_m.has_base)
    if irrigation_mode == IRRIGATION_MODE_AFTER_COLD and cold_ready and irr_ready:
        if irr_m.consumption > cold_m.consumption:
            res.irrigation_exceeds_cold = True

    water_in_res = [res.meters[m] for m in WATER_METERS if m in res.meters]
    sew_obj = tariffs.get(SEWERAGE_TARIFF)
    sew_rate = Decimal(sew_obj.rate) if sew_obj is not None else None
    if water_in_res and sew_rate is not None and sew_rate > 0:
        sew_submitted = any(m.submitted for m in water_in_res)
        sew_has_base = any(m.submitted and m.has_base for m in water_in_res)
        if sew_has_base:
            cold_cons = cold_m.consumption if cold_ready else 0
            hot_cons = hot_m.consumption if (hot_m and hot_m.submitted and hot_m.has_base) else 0
            if irrigation_mode == IRRIGATION_MODE_AFTER_COLD and irr_ready:
                sew_consumption = max(0, cold_cons - irr_m.consumption) + hot_cons
            else:
                sew_consumption = cold_cons + hot_cons
            sew_cost = _round_to_rubles(Decimal(sew_consumption) * sew_rate)
        else:
            sew_consumption = 0
            sew_cost = 0
        res.sewerage = MeterResult(
            meter_type=SEWERAGE_TARIFF,
            previous=None,
            current=None,
            consumption=sew_consumption,
            tariff=sew_rate,
            cost=sew_cost,
            has_base=sew_has_base,
            has_tariff=True,
            submitted=sew_submitted,
        )

    if include_housing_services and current_readings is None and apt is not None:
        housing_cfg = get_apartment_housing_services(apt)
        for svc in ALL_HOUSING_SERVICES:
            scfg = housing_cfg[svc]
            charge_rec = month_service_charges.get(svc)
            tariff_obj = tariffs.get(svc)
            ref_amount = _round_to_rubles(Decimal(tariff_obj.rate)) if tariff_obj is not None else None
            if not scfg["enabled"] and charge_rec is None:
                continue
            is_fixed = bool(scfg["fixed"])
            if charge_rec is not None:
                amount = int(charge_rec.amount)
                submitted = True
            elif is_fixed and scfg["enabled"]:
                amount = ref_amount if ref_amount is not None else 0
                submitted = ref_amount is not None
            else:
                amount = 0
                submitted = False

            res.housing_services[svc] = HousingServiceResult(
                service_type=svc,
                label=HOUSING_SERVICE_LABELS[svc],
                short_label=HOUSING_SERVICE_SHORT_LABELS[svc],
                fixed=is_fixed,
                reference_amount=ref_amount,
                amount=amount,
                submitted=submitted,
                from_charge=(charge_rec is not None),
            )

    return res


def format_reading_notification(
    apartment_number: str,
    meter_type: str,
    prev_val: int | None,
    new_val: int,
) -> str:
    label = "⚡ Электричество" if meter_type == "t" else METER_LABELS.get(meter_type, meter_type)
    unit = METER_UNITS.get(meter_type, "")
    if prev_val is None:
        return f"{label}: <b>{fmt_num(new_val)}</b> {unit} (начальное показание не задано)"
    if new_val < prev_val:
        return f"{label}: {fmt_num(prev_val)} → <b>{fmt_num(new_val)}</b> {unit} (корректировка)"
    diff = new_val - prev_val
    return f"{label}: {fmt_num(prev_val)} → <b>{fmt_num(new_val)}</b> {unit} (расход: {fmt_num(diff)} {unit})"


async def calculate_apartment_statistics(
    apartment_id: int,
    include_housing_services: bool = True,
) -> dict:
    """Compute monthly billing series, available resources, and years for Statistics & Comparisons."""
    today = local_today()
    apt = await crud.get_apartment(apartment_id)
    if not apt:
        raise LookupError("Объект недвижимости не найден")

    enabled_meters = get_apartment_enabled_meters(apt)
    irrigation_mode = get_apartment_irrigation_mode(apt)
    raw_months = await crud.get_reading_months(apartment_id)
    service_months = await crud.get_service_charge_months(apartment_id) if include_housing_services else []

    month_set: set[tuple[int, int]] = set(raw_months) | set(service_months)
    month_set.add((today.year, today.month))
    sorted_months_desc = sorted(month_set, reverse=True)

    monthly_map: dict[str, dict] = {}
    seen_meters: set[str] = set(enabled_meters)
    seen_services: set[str] = set()
    if include_housing_services:
        hcfg = get_apartment_housing_services(apt)
        for svc in ALL_HOUSING_SERVICES:
            if hcfg[svc]["enabled"]:
                seen_services.add(svc)
    has_sewerage_anywhere = False

    for y, m in sorted_months_desc:
        b = (
            await calculate_billing(
                apartment_id,
                year=y,
                month=m,
                include_housing_services=include_housing_services,
            )
        ).to_dict()
        monthly_map[f"{y}-{m}"] = b
        for mt in (b.get("meters") or {}).keys():
            seen_meters.add(mt)
        if b.get("sewerage"):
            has_sewerage_anywhere = True
        if include_housing_services:
            for svc in (b.get("housing_services") or {}).keys():
                seen_services.add(svc)

    # Build ordered list of available resources for per-resource yearly / all-time views
    available_resources: list[dict] = []
    sewerage_added = False
    ordered_meters = [mt for mt in ALL_METERS if mt in seen_meters]
    for idx, mt in enumerate(ordered_meters):
        label = "⚡ Электричество" if mt == "t" else METER_LABELS.get(mt, mt)
        available_resources.append({
            "id": mt,
            "label": label,
            "unit": METER_UNITS.get(mt, ""),
        })
        is_dom_water = mt in WATER_METERS
        next_is_dom_water = (idx + 1 < len(ordered_meters)) and (ordered_meters[idx + 1] in WATER_METERS)
        if has_sewerage_anywhere and is_dom_water and not next_is_dom_water and not sewerage_added:
            available_resources.append({
                "id": SEWERAGE_TARIFF,
                "label": TARIFF_LABELS.get(SEWERAGE_TARIFF, "🚰 Водоотведение"),
                "unit": "м³",
            })
            sewerage_added = True
    if has_sewerage_anywhere and not sewerage_added:
        available_resources.append({
            "id": SEWERAGE_TARIFF,
            "label": TARIFF_LABELS.get(SEWERAGE_TARIFF, "🚰 Водоотведение"),
            "unit": "м³",
        })
    if include_housing_services:
        for svc in ALL_HOUSING_SERVICES:
            if svc in seen_services:
                available_resources.append({
                    "id": svc,
                    "label": HOUSING_SERVICE_LABELS[svc],
                    "unit": "₽",
                    "is_service": True,
                })

    years_set = {y for y, _ in sorted_months_desc}
    years_set.add(today.year)
    available_years = sorted(years_set, reverse=True)

    return {
        "apartment_id": apartment_id,
        "current_year": today.year,
        "current_month": today.month,
        "irrigation_mode": irrigation_mode,
        "available_years": available_years,
        "available_resources": available_resources,
        "months": [{"year": y, "month": m} for y, m in sorted_months_desc],
        "monthly": monthly_map,
    }
