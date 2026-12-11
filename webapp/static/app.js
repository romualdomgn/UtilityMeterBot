const tg = window.Telegram?.WebApp;
if (tg) { tg.ready(); tg.expand(); }

const state = {
  user: null,
  apartments: [],
  selectedAptId: null,
  aptDetail: null,
  aptLoading: false,
  aptLoadError: null,
  activeTab: "dashboard",
  submitSubtab: "water",
  manageSubtab: "settings",
  historyMonth: "",
  aptReqSeq: 0,
  histReqSeq: 0,
  statsReqSeq: 0,
  tabRenderSeq: 0,
  reorderMode: false,
  modalBusy: false,
  appInfo: { repository: "", tg_username: "", bot_username: "", timezone_offset: 5, notification_hour: 15, notification_minute: 0, ai_enabled: false },
  aiHistory: [],
};

const ROLE_RU = { admin: "Администратор", landlord: "Владелец", tenant: "Наниматель", revoked: "Отозван" };
const MONTH_RU = ["", "Янв", "Фев", "Мар", "Апр", "Май", "Июн", "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек"];
const MONTH_FULL_RU = [
  "", "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];
const MONTH_FULL_RU_TO_NUM = {
  "Январь": 1, "Февраль": 2, "Март": 3, "Апрель": 4,
  "Май": 5, "Июнь": 6, "Июль": 7, "Август": 8,
  "Сентябрь": 9, "Октябрь": 10, "Ноябрь": 11, "Декабрь": 12,
};

function buildYearOptions(selectedYear, minYear = 2015, maxYear = null) {
  const curY = new Date().getFullYear();
  const topY = maxYear !== null ? maxYear : (curY + 1);
  const startY = Math.min(minYear, selectedYear || curY);
  const endY = Math.max(topY, selectedYear || curY);
  const opts = [];
  for (let y = endY; y >= startY; y--) {
    opts.push(`<option value="${y}" ${y === selectedYear ? "selected" : ""}>${y}</option>`);
  }
  return opts.join("");
}

function buildMonthOptions(selectedMonth) {
  const opts = [];
  for (let m = 1; m <= 12; m++) {
    opts.push(`<option value="${m}" ${m === selectedMonth ? "selected" : ""}>${MONTH_FULL_RU[m]}</option>`);
  }
  return opts.join("");
}
const VERIFY_INTERVALS = [
  { id: "6m", label: "Полгода" },
  { id: "3m", label: "3 месяца" },
  { id: "1m", label: "Месяц" },
  { id: "1w", label: "Неделя" },
];

const PROPERTY_TYPES = [
  { id: "apartment", icon: "🏢", label: "Квартира", numLabel: "Номер квартиры", placeholder: "Например: 371", inLocative: "в квартире" },
  { id: "house", icon: "🏡", label: "Дом", numLabel: "Адрес или номер дома", placeholder: "Например: Лесная, 12", inLocative: "в доме" },
  { id: "dacha", icon: "🌿", label: "Дача", numLabel: "Название или номер участка", placeholder: "Например: СНТ Весна, уч. 45", inLocative: "на даче" },
];

const METER_DEVICE_LABELS = {
  cold_water: "💧 Водомер холодной воды",
  hot_water: "♨️ Водомер горячей воды",
  irrigation: "🌱 Полив",
  t: "⚡ Электрический счётчик",
  gas: "🔥 Газ",
};

function getPhysicalMeterDevices(enabledMeters) {
  const result = [];
  let elecAdded = false;
  for (const mt of enabledMeters) {
    if (mt === "t" || MULTI_ELEC_IDS.includes(mt)) {
      if (elecAdded) continue;
      elecAdded = true;
      result.push("t");
    } else {
      result.push(mt);
    }
  }
  return result;
}

const METER_META = [
  { id: "cold_water", group: "water", label: "💧 ХВС", plain: "ХВС", unit: "м³", tariffLabel: "💧 ХВС (руб/м³)" },
  { id: "hot_water", group: "water", label: "♨️ ГВС", plain: "ГВС", unit: "м³", tariffLabel: "♨️ ГВС (руб/м³)" },
  { id: "irrigation", group: "water", houseOnly: true, label: "🌱 Полив", plain: "Полив", unit: "м³", tariffLabel: "🌱 Полив (руб/м³)" },
  { id: "t", group: "electricity", label: "⚡ Т", plain: "Т", unit: "кВт·ч", tariffLabel: "⚡ Т (руб/кВт·ч)" },
  { id: "t1", group: "electricity", label: "⚡ Т1", plain: "Т1", unit: "кВт·ч", tariffLabel: "⚡ Т1 (руб/кВт·ч)" },
  { id: "t2", group: "electricity", label: "⚡ Т2", plain: "Т2", unit: "кВт·ч", tariffLabel: "⚡ Т2 (руб/кВт·ч)" },
  { id: "t3", group: "electricity", label: "⚡ Т3", plain: "Т3", unit: "кВт·ч", tariffLabel: "⚡ Т3 (руб/кВт·ч)" },
  { id: "gas", group: "gas", label: "🔥 Газ", plain: "Газ", unit: "м³", tariffLabel: "🔥 Газ (руб/м³)" },
];

const WATER_GAS_METERS = METER_META.filter(m => m.group === "water" || m.group === "gas");
const HOUSING_SERVICE_META = [
  { id: "kapremont", label: "🛠 Капремонт", plain: "Капремонт", short: "Капремонт" },
  { id: "garbage", label: "🗑 Вывоз мусора", plain: "Вывоз мусора", short: "Вывоз мусора" },
  { id: "management_company", label: "🏢 Управляющая компания", plain: "Управляющая компания", short: "УК" },
  { id: "heating", label: "🌡 Теплофикация", plain: "Теплофикация", short: "Теплофикация" },
];
const HOUSING_SERVICE_IDS = HOUSING_SERVICE_META.map(s => s.id);

function getEnabledHousingServices(apt) {
  if (!apt) return [];
  return HOUSING_SERVICE_META.filter(s => Boolean(apt[`${s.id}_enabled`]));
}

function getNonFixedHousingServices(apt) {
  if (!apt) return [];
  return HOUSING_SERVICE_META.filter(s => Boolean(apt[`${s.id}_enabled`]) && !Boolean(apt[`${s.id}_fixed`]));
}

function getFixedHousingServices(apt) {
  if (!apt) return [];
  return HOUSING_SERVICE_META.filter(s => Boolean(apt[`${s.id}_enabled`]) && Boolean(apt[`${s.id}_fixed`]));
}
const ELECTRICITY_METER_META = METER_META.filter(m => m.group === "electricity");
const MULTI_ELEC_IDS = ["t1", "t2", "t3"];
const DEFAULT_NEW_METERS = ["cold_water", "hot_water", "t"];
const MAX_READING_DIGITS = 12;

function genSubmissionId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, s => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[s]));
}

function fmtNum(val) {
  if (val === null || val === undefined || val === "") return "—";
  const num = Number(val);
  if (!Number.isFinite(num)) return String(val);
  const parts = String(num).split(".");
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  return parts.join(".");
}

// HIGH-09: never silently alter decimals, negatives, letters, or >12-digit numbers
function formatIntSpaces(raw) {
  if (raw === null || raw === undefined) return "";
  const str = String(raw);
  if (!str.trim()) return "";
  if (!/^[\d\s\u00A0\u202F]+$/.test(str)) return str;
  let digits = str.replace(/[\s\u00A0\u202F]+/g, "");
  if (!digits || digits.length > MAX_READING_DIGITS) return str;
  digits = digits.replace(/^0+(?=\d)/, "");
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
}

function parseIntSpaces(raw) {
  const str = String(raw ?? "");
  const cleaned = str.replace(/[\s\u00A0\u202F]+/g, "");
  if (cleaned === "") return { empty: true, ok: true, digits: "", value: null, error: null };
  if (/^-/.test(cleaned)) {
    return { empty: false, ok: false, digits: "", value: null, error: "Отрицательные значения не допускаются." };
  }
  if (/[.,]/.test(cleaned)) {
    return { empty: false, ok: false, digits: "", value: null, error: "Введите целое число без дробной части." };
  }
  if (!/^\d+$/.test(cleaned)) {
    return { empty: false, ok: false, digits: "", value: null, error: "Допускаются только цифры (целые числа)." };
  }
  const norm = cleaned.replace(/^0+(?=\d)/, "");
  if (norm.length > MAX_READING_DIGITS) {
    return { empty: false, ok: false, digits: "", value: null, error: `Слишком большое число (максимум ${MAX_READING_DIGITS} цифр).` };
  }
  const val = parseInt(norm, 10);
  if (!Number.isSafeInteger(val)) {
    return { empty: false, ok: false, digits: "", value: null, error: "Число превышает допустимый предел." };
  }
  return { empty: false, ok: true, digits: norm, value: val, error: null };
}

function attachIntMask(input) {
  if (!input || input.dataset.intMaskBound === "1") return;
  input.dataset.intMaskBound = "1";

  const setCaretByDigitIndex = (formatted, digitIdx) => {
    let seen = 0;
    let pos = formatted.length;
    if (digitIdx <= 0) {
      pos = 0;
    } else {
      for (let i = 0; i < formatted.length; i++) {
        if (/\d/.test(formatted[i])) {
          seen++;
          if (seen === digitIdx) {
            pos = i + 1;
            break;
          }
        }
      }
    }
    try { input.setSelectionRange(pos, pos); } catch (_) {}
  };

  if (input.value) {
    input.value = formatIntSpaces(input.value);
  }

  input.addEventListener("keydown", (e) => {
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? 0;
    if (start !== end) return;

    if (e.key === "Backspace" && start > 0 && input.value[start - 1] === "\u00A0") {
      e.preventDefault();
      const digitsBefore = input.value.slice(0, start - 1).replace(/\D/g, "").length;
      const before = input.value.slice(0, Math.max(0, start - 2));
      const after = input.value.slice(start);
      const formatted = formatIntSpaces(before + after);
      input.value = formatted;
      setCaretByDigitIndex(formatted, Math.max(0, digitsBefore - 1));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    } else if (e.key === "Delete" && start < input.value.length && input.value[start] === "\u00A0") {
      e.preventDefault();
      const digitsBefore = input.value.slice(0, start).replace(/\D/g, "").length;
      const before = input.value.slice(0, start);
      const after = input.value.slice(start + 2);
      const formatted = formatIntSpaces(before + after);
      input.value = formatted;
      setCaretByDigitIndex(formatted, digitsBefore);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });

  input.addEventListener("input", () => {
    const raw = input.value;
    const parsed = parseIntSpaces(raw);
    input.classList.toggle("input-error", !parsed.empty && !parsed.ok);
    if (!parsed.empty && parsed.ok) {
      const caret = input.selectionStart ?? raw.length;
      const digitsBefore = raw.slice(0, caret).replace(/\D/g, "").length;
      const formatted = formatIntSpaces(raw);
      if (formatted !== raw) {
        input.value = formatted;
        setCaretByDigitIndex(formatted, digitsBefore);
      }
    }
  });
}

const TIMEZONE_OPTIONS = [
  { offset: -12, label: "Остров Бейкер (UTC-12)" },
  { offset: -11, label: "Паго-Паго (UTC-11)" },
  { offset: -10, label: "Гонолулу (UTC-10)" },
  { offset: -9, label: "Анкоридж (UTC-9)" },
  { offset: -8, label: "Лос-Анджелес (UTC-8)" },
  { offset: -7, label: "Денвер (UTC-7)" },
  { offset: -6, label: "Мехико (UTC-6)" },
  { offset: -5, label: "Нью-Йорк (UTC-5)" },
  { offset: -4, label: "Сантьяго (UTC-4)" },
  { offset: -3, label: "Буэнос-Айрес (UTC-3)" },
  { offset: -2, label: "Южная Георгия (UTC-2)" },
  { offset: -1, label: "Прая (UTC-1)" },
  { offset: 0, label: "Лондон (UTC+0)" },
  { offset: 1, label: "Берлин (UTC+1)" },
  { offset: 2, label: "Калининград (UTC+2)" },
  { offset: 3, label: "Москва (UTC+3)" },
  { offset: 4, label: "Самара (UTC+4)" },
  { offset: 5, label: "Магнитогорск (UTC+5)" },
  { offset: 6, label: "Омск (UTC+6)" },
  { offset: 7, label: "Новосибирск (UTC+7)" },
  { offset: 8, label: "Иркутск (UTC+8)" },
  { offset: 9, label: "Якутск (UTC+9)" },
  { offset: 10, label: "Владивосток (UTC+10)" },
  { offset: 11, label: "Магадан (UTC+11)" },
  { offset: 12, label: "Петропавловск-Камчатский (UTC+12)" },
  { offset: 13, label: "Нукуалофа (UTC+13)" },
  { offset: 14, label: "Киритимати (UTC+14)" },
];

function getActiveNotificationSchedule() {
  const ns = state.aptDetail?.notification_settings;
  const tz = Number.isInteger(ns?.timezone_offset)
    ? ns.timezone_offset
    : Number.isInteger(state.appInfo?.timezone_offset) ? state.appInfo.timezone_offset : 5;
  const hour = Number.isInteger(ns?.notification_hour)
    ? ns.notification_hour
    : Number.isInteger(state.appInfo?.notification_hour) ? state.appInfo.notification_hour : 15;
  const minute = Number.isInteger(ns?.notification_minute)
    ? ns.notification_minute
    : Number.isInteger(state.appInfo?.notification_minute) ? state.appInfo.notification_minute : 0;
  const tzSign = tz >= 0 ? "+" : "";
  const timeStr = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  const tzStr = `UTC${tzSign}${tz}`;
  return { tz, hour, minute, timeStr, tzStr, fullStr: `${timeStr} (${tzStr})` };
}

function roundCostHalfUp(units, rate) {
  // BUG-08: integer-scaled ROUND_HALF_UP matching Python Decimal.quantize(1, ROUND_HALF_UP)
  const scaledRate = Math.round(Number(rate) * 10000);
  return Math.floor((Math.max(0, Number(units)) * scaledRate + 5000) / 10000);
}

function hasContract(apt) {
  if (!apt) return false;
  return Boolean(
    String(apt.agreement_no || "").trim() ||
    apt.agreement_date_start ||
    apt.agreement_date_finish ||
    apt.rent_payment_day
  );
}

function fmtDaysRu(n) {
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${n} дней`;
  if (mod10 === 1) return `${n} день`;
  if (mod10 >= 2 && mod10 <= 4) return `${n} дня`;
  return `${n} дней`;
}

function isPropertyRented(apt) {
  if (!apt) return false;
  return Boolean(apt.is_rented || apt.has_tenant || hasContract(apt));
}

function fmtDate(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return d ? `${d}.${m}.${y}` : iso;
}

function isoToDisplayDate(iso) {
  if (!iso) return "";
  const m = String(iso).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso);
}

function formatDateMask(raw) {
  const trimmed = String(raw || "").trim();
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return `${isoMatch[3]}.${isoMatch[2]}.${isoMatch[1]}`;
  }
  const digits = trimmed.replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}.${digits.slice(2)}`;
  return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4, 8)}`;
}

function parseDisplayDate(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return { ok: true, iso: null, display: null };
  const m = trimmed.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!m) {
    return { ok: false, error: "Укажите дату в формате ДД.ММ.ГГГГ (например, 25.11.2026)" };
  }
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return { ok: false, error: `Некорректная дата: ${trimmed}` };
  }
  const dt = new Date(year, month - 1, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    return { ok: false, error: `Такой даты не существует: ${trimmed}` };
  }
  return {
    ok: true,
    iso: `${m[3]}-${m[2]}-${m[1]}`,
    display: `${m[1]}.${m[2]}.${m[3]}`,
  };
}

const LONG_TERM_CONTRACT_WARNING =
  "Срок договора больше года! Если срок договора превышает 12 месяцев, " +
  "возникающее обременение права собственности (факт долгосрочного найма) нужно зарегистрировать в Росреестре! " +
  "Безопасный срок договора найма не более 11 месяцев с дальнейшим продлением проживания по новому договору!";

function isContractOverOneYear(startIso, endIso) {
  if (!startIso || !endIso) return false;
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  const maxDay = new Date(sy + 1, sm, 0).getDate();
  const limitYear = sy + 1;
  const limitMonth = sm;
  const limitDay = Math.min(sd, maxDay);
  if (ey !== limitYear) return ey > limitYear;
  if (em !== limitMonth) return em > limitMonth;
  return ed > limitDay;
}

function attachDateField(textId, nativeId) {
  const textEl = document.getElementById(textId);
  const nativeEl = document.getElementById(nativeId);
  if (!textEl) return;

  textEl.addEventListener("input", () => {
    const formatted = formatDateMask(textEl.value);
    textEl.value = formatted;
    if (!nativeEl) return;
    const parsed = parseDisplayDate(formatted);
    if (parsed.ok) {
      nativeEl.value = parsed.iso || "";
    }
  });

  if (nativeEl) {
    nativeEl.addEventListener("click", () => {
      try { nativeEl.showPicker?.(); } catch (_) {}
    });
    nativeEl.addEventListener("change", () => {
      textEl.value = isoToDisplayDate(nativeEl.value);
      textEl.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
}

function dateFieldHtml(textId, nativeId, isoVal, ariaLabel) {
  return `
    <div class="date-input-wrap">
      <input type="text" inputmode="numeric" id="${textId}" class="date-mask" maxlength="10" placeholder="ДД.ММ.ГГГГ" value="${esc(isoToDisplayDate(isoVal))}" />
      <span class="date-picker-trigger" title="Выбрать в календаре">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
        <input type="date" id="${nativeId}" class="date-native-overlay" tabindex="-1" aria-label="${esc(ariaLabel)}" value="${esc(isoVal || "")}" />
      </span>
    </div>`;
}

function haptic(kind = "light") {
  try {
    const hf = tg?.HapticFeedback;
    if (!hf) return;
    if (kind === "success" || kind === "error" || kind === "warning") {
      hf.notificationOccurred(kind);
    } else {
      hf.impactOccurred(kind);
    }
  } catch (_) {}
}

function showToast(msg, type = "info") {
  const el = document.getElementById("toast");
  const isErr = type === "error" || msg.startsWith("❌");
  const isOk = type === "ok" || msg.startsWith("✅");
  el.textContent = msg;
  el.className = "toast" + (isErr ? " toast-error" : isOk ? " toast-ok" : "");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add("hidden"), isErr ? 5500 : 3400);
  if (isErr) haptic("error");
  else if (isOk) haptic("success");
}

document.getElementById("toast")?.addEventListener("click", () => {
  document.getElementById("toast")?.classList.add("hidden");
});

function showLoading(root, text = "Загрузка...") {
  root.innerHTML = `
    <div class="card center muted loading-card">
      <span class="spinner"></span>
      <span>${esc(text)}</span>
    </div>`;
}

function getPropertyMeta(typeId) {
  return PROPERTY_TYPES.find(t => t.id === typeId) || PROPERTY_TYPES[0];
}

function propTitle(apt) {
  if (!apt) return "";
  return apt.full_title || apt.display_name || `Кв. №${apt.number}`;
}

function propShort(apt) {
  if (!apt) return "";
  return apt.display_name || `Кв. №${apt.number}`;
}

function propIcon(apt) {
  return apt?.property_icon || getPropertyMeta(apt?.property_type).icon;
}

function getEnabledMeters(apt) {
  if (Array.isArray(apt?.enabled_meters) && apt.enabled_meters.length) {
    return apt.enabled_meters;
  }
  return ["cold_water", "hot_water", "t1", "t2", "t3"];
}

function getEnabledGroups(apt) {
  const enabled = new Set(getEnabledMeters(apt));
  const groups = [];
  if (enabled.has("cold_water") || enabled.has("hot_water") || enabled.has("irrigation")) groups.push("water");
  if (enabled.has("t") || enabled.has("t1") || enabled.has("t2") || enabled.has("t3")) groups.push("electricity");
  if (enabled.has("gas")) groups.push("gas");
  return groups;
}

function wireTelegramLinks(container) {
  container.querySelectorAll(".tg-link").forEach(link => {
    link.addEventListener("click", (e) => {
      const url = link.dataset.tgLink || link.getAttribute("href");
      if (url && tg?.openTelegramLink) {
        e.preventDefault();
        tg.openTelegramLink(url);
      }
    });
  });
  container.querySelectorAll(".ext-link").forEach(link => {
    link.addEventListener("click", (e) => {
      const url = link.dataset.extLink || link.getAttribute("href");
      if (url && tg?.openLink) {
        e.preventDefault();
        tg.openLink(url);
      }
    });
  });
}

// ── Modal dialog (MEDIUM-13: double-click & busy-close protection) ────
function ensureModalCloseButton(modalCard) {
  if (!modalCard) return null;
  let closeBtn = modalCard.querySelector("#modal-close-x");
  if (!closeBtn) {
    closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.id = "modal-close-x";
    closeBtn.className = "modal-close-btn";
    closeBtn.setAttribute("aria-label", "Закрыть");
    closeBtn.title = "Закрыть";
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => {
      if (state.modalBusy) return;
      haptic("light");
      closeModal();
    });
    modalCard.prepend(closeBtn);
  }
  closeBtn.disabled = false;
  return closeBtn;
}

function openModal(title, bodyHtml, buttons, opts = {}) {
  state.modalBusy = false;
  const modalCard = document.querySelector("#modal-overlay .modal-card");
  if (modalCard) {
    modalCard.className = opts.cardClass ? `modal-card ${opts.cardClass}` : "modal-card";
  }
  const closeXBtn = ensureModalCloseButton(modalCard);
  document.getElementById("modal-title").textContent = title;
  const bodyEl = document.getElementById("modal-body");
  bodyEl.innerHTML = bodyHtml;
  bodyEl.querySelectorAll(".int-mask").forEach(attachIntMask);
  wireTelegramLinks(bodyEl);

  const actions = document.getElementById("modal-actions");
  actions.className = opts.stackActions ? "modal-actions-stack mt-12" : "row-gap mt-12";
  actions.innerHTML = "";
  const createdButtons = [];

  buttons.forEach(b => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `btn ${b.cls || ""}`;
    btn.textContent = b.label;
    if (b.id) btn.id = b.id;
    if (b.disabled) btn.disabled = true;
    createdButtons.push({ el: btn, def: b });

    btn.onclick = async () => {
      if (btn.disabled || state.modalBusy) return;
      if (!b.onClick) { closeModal(); return; }

      const prevStates = createdButtons.map(x => ({ el: x.el, disabled: x.el.disabled, text: x.el.textContent }));
      state.modalBusy = true;
      createdButtons.forEach(x => { x.el.disabled = true; });
      if (closeXBtn) closeXBtn.disabled = true;
      btn.textContent = b.busyLabel || "Выполняю...";

      let shouldClose = true;
      try {
        const result = await b.onClick();
        if (result === false) shouldClose = false;
      } catch (err) {
        showToast("❌ " + (err?.message || "Ошибка выполнения"), "error");
        shouldClose = false;
      } finally {
        state.modalBusy = false;
        if (!shouldClose) {
          prevStates.forEach(ps => {
            ps.el.disabled = ps.disabled;
            ps.el.textContent = ps.text;
          });
          if (closeXBtn) closeXBtn.disabled = false;
        }
      }
      if (shouldClose) closeModal();
    };
    actions.appendChild(btn);
  });
  document.getElementById("modal-overlay").classList.remove("hidden");
}

function closeModal(force = false) {
  if (state.modalBusy && !force) return;
  document.getElementById("modal-overlay").classList.add("hidden");
}

document.getElementById("modal-overlay")?.addEventListener("click", (e) => {
  if (e.target.id === "modal-overlay") closeModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !document.getElementById("modal-overlay").classList.contains("hidden")) {
    closeModal();
  }
});

// ── API client (LOW-06: structured FastAPI 422 & network error parsing) ─
function isHtmlPayload(text) {
  const trimmed = String(text || "").trim();
  return /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed) || /<(head|body|title)[\s>]/i.test(trimmed);
}

function formatApiErrorDetail(detail, status) {
  if (typeof detail === "string" && detail.trim()) {
    if (!isHtmlPayload(detail)) return detail.trim();
  }
  if (Array.isArray(detail) && detail.length) {
    const msgs = detail.map(item => {
      if (typeof item === "string") return item;
      const type = item?.type || "";
      const loc = Array.isArray(item?.loc) ? item.loc[item.loc.length - 1] : "";
      if (type === "int_type" || type === "int_parsing") return `Поле «${loc}» должно быть целым числом`;
      if (type === "greater_than_equal") return `Поле «${loc}» меньше допустимого значения`;
      if (type === "less_than_equal") return `Поле «${loc}» превышает допустимое значение`;
      if (type === "missing") return `Не заполнено обязательное поле «${loc}»`;
      return item?.msg || "Некорректные данные";
    });
    return msgs.join("; ");
  }
  if (status === 401) return "Сессия Telegram устарела. Закройте и откройте Mini App заново.";
  if (status === 403) return "Нет доступа.";
  if (status === 413) return "Файл слишком большой.";
  if (status === 502 || status === 503 || status === 504) {
    return `Временный сбой связи с сервером (${status}). Повторите попытку через пару секунд.`;
  }
  if (status >= 500) return `Ошибка сервера (${status}). Попробуйте повторить позже.`;
  return `Ошибка запроса (${status})`;
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  headers["X-Init-Data"] = tg?.initData || "";
  const fetchOpts = { ...options, headers };
  if (fetchOpts.body && !(fetchOpts.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    fetchOpts.body = JSON.stringify(fetchOpts.body);
  }

  const method = String(fetchOpts.method || "GET").toUpperCase();
  const canRetry = method === "GET";
  const maxAttempts = canRetry ? 3 : 1;
  const retryDelays = [350, 900];

  let resp = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      resp = await fetch(path, fetchOpts);
    } catch (_) {
      if (attempt < maxAttempts - 1) {
        await new Promise(r => setTimeout(r, retryDelays[attempt] || 500));
        continue;
      }
      const netErr = new Error("Нет соединения с сервером. Проверьте интернет и повторите попытку.");
      netErr.isNetwork = true;
      netErr.status = 0;
      throw netErr;
    }

    if (canRetry && (resp.status === 502 || resp.status === 503 || resp.status === 504) && attempt < maxAttempts - 1) {
      await new Promise(r => setTimeout(r, retryDelays[attempt] || 500));
      continue;
    }
    break;
  }

  let data = null;
  const ct = resp.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    data = await resp.json().catch(() => null);
  } else {
    const txt = await resp.text().catch(() => "");
    if (isHtmlPayload(txt)) {
      data = { detail: null };
    } else {
      try { data = JSON.parse(txt); } catch (_) { data = { detail: txt || null }; }
    }
  }

  if (!resp.ok) {
    const msg = formatApiErrorDetail(data?.detail, resp.status);
    const err = new Error(msg);
    err.status = resp.status;
    err.isNetwork = false;
    throw err;
  }
  return data ?? {};
}

function updateUserBadge() {
  if (!state.user) return;
  document.getElementById("user-badge").textContent =
    `${state.user.name} · ${ROLE_RU[state.user.role] || state.user.role}`;
  const btn = document.getElementById("edit-profile-btn");
  const ico = document.getElementById("edit-profile-ico");
  btn.disabled = false;
  ico.classList.remove("hidden");
}

function openEditOwnNameModal() {
  if (!state.user) return;
  const initialName = String(state.user.name || "").trim();
  openModal("✏️ Изменить моё имя", `
    <div class="field">
      <label>Ваше отображаемое имя</label>
      <input type="text" id="own-name-input" maxlength="120" value="${esc(state.user.name)}" placeholder="Введите имя" />
    </div>
  `, [
    {
      id: "modal-save-own-name",
      label: "Сохранить",
      disabled: true,
      onClick: async () => {
        const name = document.getElementById("own-name-input").value.trim();
        if (!name) { showToast("Имя не может быть пустым", "error"); return false; }
        try {
          const res = await api("/api/me/profile", { method: "PUT", body: { name } });
          state.user.name = res.name;
          updateUserBadge();
          showToast("✅ Имя обновлено");
          if (state.selectedAptId) await loadApartmentDetail(state.selectedAptId);
          await renderTab();
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    { label: "Отмена", cls: "btn-secondary" },
  ]);

  const inputEl = document.getElementById("own-name-input");
  const saveBtn = document.getElementById("modal-save-own-name");
  inputEl?.addEventListener("input", () => {
    const val = inputEl.value.trim();
    if (saveBtn) saveBtn.disabled = !val || val === initialName;
  });
}

document.getElementById("edit-profile-btn")?.addEventListener("click", openEditOwnNameModal);

// ── Bootstrap (LOW-07: distinguish network, 401, 403, 5xx errors) ─────
async function loadBootstrap(applyUrlTab = false) {
  const content = document.getElementById("content");
  try {
    const me = await api("/api/me");
    state.user = me.user;
    state.apartments = me.apartments;
    if (me.app_info) {
      state.appInfo = me.app_info;
    }
    let requestedAptMissing = false;
    if (applyUrlTab) {
      const params = new URLSearchParams(window.location.search);
      const aptIdRaw = params.get("apt_id");
      if (aptIdRaw) {
        const parsedAptId = Number(aptIdRaw);
        if (Number.isInteger(parsedAptId) && state.apartments.some(a => a.id === parsedAptId)) {
          state.selectedAptId = parsedAptId;
        } else {
          requestedAptMissing = true;
        }
      }
      const tabParam = params.get("tab");
      if (!requestedAptMissing) {
        if (tabParam === "water" || tabParam === "electricity" || tabParam === "gas" || (tabParam === "housing" && state.user?.role !== "tenant")) {
          state.activeTab = "submit";
          state.submitSubtab = tabParam;
        } else if (tabParam && ["dashboard", "apartments", "families", "history", "photo", "info", "admin"].includes(tabParam)) {
          state.activeTab = (tabParam === "history" && state.user?.role === "tenant") ? "info" : tabParam;
        }
      } else {
        state.activeTab = "dashboard";
      }
    }

    if (!state.selectedAptId || !state.apartments.some(a => a.id === state.selectedAptId)) {
      state.selectedAptId = state.apartments[0]?.id || null;
    }

    updateUserBadge();
    renderAptSelector();
    renderNav();
    if (requestedAptMissing) {
      showToast("⚠️ Объект из напоминания недоступен или был удалён", "error");
    }

    if (state.selectedAptId) {
      await loadApartmentDetail(state.selectedAptId);
    } else {
      state.aptDetail = null;
      state.aptLoadError = null;
    }
    await renderTab();
  } catch (err) {
    if (err.status === 403) {
      content.innerHTML = `
        <div class="card center">
          <h3>⛔ Нет доступа</h3>
          <p class="muted">${esc(err.message)}</p>
          <p class="small muted">Обратитесь к владельцу объекта или администратору.</p>
        </div>`;
    } else if (err.status === 401) {
      content.innerHTML = `
        <div class="card center">
          <h3>🔒 Сессия устарела</h3>
          <p class="muted">${esc(err.message)}</p>
          <p class="small muted">Закройте окно и откройте приложение заново через кнопку меню в Telegram-боте.</p>
        </div>`;
    } else {
      content.innerHTML = `
        <div class="card center">
          <h3>⚠️ Ошибка подключения</h3>
          <p class="muted">${esc(err.message)}</p>
          <button class="btn mt-12" id="btn-retry-bootstrap">🔄 Повторить</button>
        </div>`;
      document.getElementById("btn-retry-bootstrap")?.addEventListener("click", () => {
        showLoading(content, "Подключение к серверу...");
        loadBootstrap(applyUrlTab);
      });
    }
  }
}

// HIGH-08: clear stale aptDetail immediately on switch & guard async responses
async function loadApartmentDetail(aptId) {
  if (!aptId) {
    state.aptDetail = null;
    state.aptLoading = false;
    state.aptLoadError = null;
    return true;
  }
  const seq = ++state.aptReqSeq;
  if (state.aptDetail?.apartment?.id !== aptId) {
    state.aptDetail = null;
  }
  state.aptLoading = true;
  state.aptLoadError = null;

  try {
    const detail = await api(`/api/apartments/${aptId}`);
    if (seq !== state.aptReqSeq || aptId !== state.selectedAptId) return false;
    state.aptDetail = detail;
    state.aptLoading = false;
    state.aptLoadError = null;
    if (detail?.apartment) {
      const idx = state.apartments.findIndex(a => a.id === detail.apartment.id);
      if (idx !== -1) {
        state.apartments[idx] = detail.apartment;
        renderAptSelector();
      }
    }
    return true;
  } catch (err) {
    if (seq !== state.aptReqSeq || aptId !== state.selectedAptId) return false;
    state.aptLoading = false;
    state.aptLoadError = err.message || "Не удалось загрузить объект";
    return false;
  }
}

async function selectApartment(nextId) {
  if (!nextId || nextId === state.selectedAptId) return;
  haptic("light");
  state.selectedAptId = nextId;
  state.aptDetail = null;
  state.aptLoadError = null;
  state.historyMonth = "";
  state.tabRenderSeq++;
  renderAptSelector();
  const root = document.getElementById("content");
  showLoading(root, "Загружаю данные объекта...");
  await loadApartmentDetail(state.selectedAptId);
  if (state.selectedAptId === nextId) {
    await renderTab();
  }
}

function renderAptSelector() {
  const sel = document.getElementById("apt-selector");
  if (state.apartments.length <= 1) { sel.classList.add("hidden"); return; }
  sel.classList.remove("hidden");
  const isTenant = state.user?.role === "tenant";
  sel.innerHTML = state.apartments
    .map(a => `<option value="${a.id}" ${a.id === state.selectedAptId ? "selected" : ""}>${esc(propIcon(a))} ${esc(propShort(a))}${!isTenant && isPropertyRented(a) ? " 👤" : ""}</option>`)
    .join("");
  sel.onchange = () => selectApartment(Number(sel.value));
}

function getNavItems() {
  const r = state.user.role;
  if (r === "tenant") {
    return [
      { id: "dashboard", ico: "📊", label: "Обзор" },
      { id: "submit", ico: "💧", label: "Подать" },
      { id: "photo", ico: "📷", label: "Фото" },
      { id: "info", ico: "ℹ️", label: "Информация" },
    ];
  }
  return [
    { id: "dashboard", ico: "📊", label: "Обзор" },
    { id: "submit", ico: "💧", label: "Подать" },
    { id: "apartments", ico: "🌆", label: "Недвижимость" },
    { id: "families", ico: "👨‍👩‍👧‍👦", label: "Люди" },
    { id: "admin", ico: "🔧", label: "Управление" },
  ];
}

function renderNav() {
  const nav = document.getElementById("bottom-nav");
  nav.classList.remove("hidden");
  const items = getNavItems();
  nav.innerHTML = items.map(it => `
    <button class="nav-item ${state.activeTab === it.id ? "active" : ""}" data-tab="${it.id}">
      <span class="ico">${it.ico}</span><span>${it.label}</span>
    </button>
  `).join("");
  nav.querySelectorAll(".nav-item").forEach(btn => {
    btn.onclick = async () => {
      if (state.activeTab === btn.dataset.tab) return;
      haptic("light");
      if (state.reorderMode) {
        state.reorderMode = false;
        try { tg?.enableVerticalSwipes?.(); } catch (_) {}
      }
      state.activeTab = btn.dataset.tab;
      renderNav();
      await renderTab();
    };
  });
}

function renderAptLoadGuard(root) {
  if (!state.selectedAptId) return false;
  if (state.aptLoading) {
    showLoading(root, "Загружаю данные объекта...");
    return true;
  }
  if (state.aptLoadError) {
    root.innerHTML = `
      <div class="card center">
        <h3>⚠️ Не удалось загрузить объект</h3>
        <p class="muted">${esc(state.aptLoadError)}</p>
        <button class="btn mt-12" id="btn-retry-apt">🔄 Повторить</button>
      </div>`;
    document.getElementById("btn-retry-apt")?.addEventListener("click", async () => {
      showLoading(root, "Загружаю данные объекта...");
      await loadApartmentDetail(state.selectedAptId);
      await renderTab();
    });
    return true;
  }
  if (state.aptDetail && state.aptDetail.apartment?.id !== state.selectedAptId) {
    showLoading(root, "Загружаю данные объекта...");
    return true;
  }
  return false;
}

async function renderTab() {
  renderNav();
  const root = document.getElementById("content");
  const renderSeq = ++state.tabRenderSeq;
  try {
    if (["dashboard", "submit", "photo", "apartments"].includes(state.activeTab)) {
      if (renderAptLoadGuard(root)) return;
    }
    if (state.activeTab === "dashboard") return renderDashboard(root);
    if (state.activeTab === "submit") return renderSubmit(root);
    if (state.activeTab === "history") { showLoading(root, "Загружаю историю..."); return await renderHistory(root, renderSeq); }
    if (state.activeTab === "photo") return renderPhoto(root);
    if (state.activeTab === "info") return renderInfo(root);
    if (state.activeTab === "apartments") return renderApartments(root);
    if (state.activeTab === "families") { showLoading(root, "Загружаю список людей..."); return await renderFamilies(root, renderSeq); }
    if (state.activeTab === "admin") { showLoading(root, "Загружаю панель управления..."); return await renderAdmin(root, renderSeq); }
  } catch (err) {
    if (renderSeq !== state.tabRenderSeq) return;
    root.innerHTML = `
      <div class="card center">
        <p class="muted">${esc(err.message)}</p>
        <button class="btn btn-secondary mt-8" id="btn-retry-tab">🔄 Повторить</button>
      </div>`;
    document.getElementById("btn-retry-tab")?.addEventListener("click", () => renderTab());
  }
}

// ── Dashboard (Обзор) ─────────────────────────────────────────────────
function formatTenantContractLine(apt) {
  const rawNo = String(apt.agreement_no || "").trim().replace(/^№\s*/i, "");
  const numPart = rawNo ? `№${esc(rawNo)}` : "б/н";
  if (!rawNo && !apt.agreement_date_start && !apt.agreement_date_finish) {
    return "📄 Договор: не указан";
  }
  return `📄 Договор ${numPart} от ${fmtDate(apt.agreement_date_start)} до ${fmtDate(apt.agreement_date_finish)}`;
}

function renderMeterRow(m, isTenant = false, irrigationMode = "parallel") {
  const displayLabel = m.meter_type === "t" ? "⚡ Электричество" : m.label;
  const isIrrAfterCold = m.meter_type === "irrigation" && irrigationMode === "after_cold";
  const replacedTag = m.replaced ? " · замена счётчика" : "";
  let subline;
  let rightCol;
  if (isTenant) {
    if (!m.submitted) {
      const prevTxt = m.has_base ? `пред.: ${fmtNum(m.previous)} ${esc(m.unit)}` : "начальное не задано";
      subline = `Ещё не подано (${prevTxt})`;
      rightCol = `<span class="small muted">0 ${esc(m.unit)}</span>`;
    } else if (!m.has_base) {
      subline = `Подано: ${fmtNum(m.current)} ${esc(m.unit)} · <b>не задано начальное показание</b>`;
      rightCol = `<span class="small muted">${fmtNum(m.current)} ${esc(m.unit)}</span>`;
    } else {
      subline = `${fmtNum(m.previous)} → ${fmtNum(m.current)} ${esc(m.unit)}${replacedTag}`;
      rightCol = `<div class="bold">${fmtNum(m.consumption)} ${esc(m.unit)}</div>`;
    }
  } else if (isIrrAfterCold) {
    if (!m.submitted) {
      const prevTxt = m.has_base ? `пред.: ${fmtNum(m.previous)} ${esc(m.unit)}` : "начальное не задано";
      subline = `Ещё не подано (${prevTxt}) · после ХВС`;
      rightCol = `<span class="small muted">в ХВС</span>`;
    } else if (!m.has_base) {
      subline = `Подано: ${fmtNum(m.current)} ${esc(m.unit)} · <b>не задано начальное показание</b>`;
      rightCol = `<span class="small muted">—</span>`;
    } else {
      subline = `${fmtNum(m.previous)} → ${fmtNum(m.current)} ${esc(m.unit)} (расход ${fmtNum(m.consumption)} ${esc(m.unit)}, по тарифу ХВС · вычет из водоотведения${replacedTag})`;
      rightCol = `<span class="small muted">в ХВС</span>`;
    }
  } else {
    if (!m.submitted) {
      const prevTxt = m.has_base ? `пред.: ${fmtNum(m.previous)} ${esc(m.unit)}` : "начальное не задано";
      subline = `Ещё не подано (${prevTxt})`;
      rightCol = `<span class="small muted">0 ₽</span>`;
    } else if (!m.has_base) {
      subline = `Подано: ${fmtNum(m.current)} ${esc(m.unit)} · <b>не задано начальное показание</b>`;
      rightCol = `<span class="small muted">—</span>`;
    } else if (!m.has_tariff) {
      subline = `${fmtNum(m.previous)} → ${fmtNum(m.current)} ${esc(m.unit)} (расход ${fmtNum(m.consumption)} ${esc(m.unit)}) · <b>не задан тариф</b>`;
      rightCol = `<span class="small muted">—</span>`;
    } else {
      subline = `${fmtNum(m.previous)} → ${fmtNum(m.current)} ${esc(m.unit)} (расход ${fmtNum(m.consumption)} ${esc(m.unit)}, тариф ${fmtNum(m.tariff)} ₽${replacedTag})`;
      rightCol = `<div class="bold">${fmtNum(m.cost)} ₽</div>`;
    }
  }
  return `
    <div class="table-row">
      <div><div class="bold">${esc(displayLabel)}</div><div class="small muted">${subline}</div></div>
      ${rightCol}
    </div>`;
}

function renderSewerageRow(sew, billing = null) {
  if (!sew) return "";
  const hasGvs = Boolean(billing?.meters?.hot_water);
  const isAfterCold = billing?.irrigation_mode === "after_cold" && Boolean(billing?.meters?.irrigation);
  const formula = isAfterCold
    ? (hasGvs ? "ХВС + ГВС минус Полив" : "ХВС минус Полив")
    : (hasGvs ? "ХВС + ГВС" : "ХВС");

  let subline;
  let rightCol;
  if (!sew.submitted) {
    subline = `${formula} · ещё не подано (тариф ${fmtNum(sew.tariff)} ₽)`;
    rightCol = `<span class="small muted">0 ₽</span>`;
  } else if (!sew.has_base) {
    subline = `${formula} · <b>не задано начальное показание</b>`;
    rightCol = `<span class="small muted">—</span>`;
  } else {
    subline = `${formula}: ${fmtNum(sew.consumption)} м³ (тариф ${fmtNum(sew.tariff)} ₽)`;
    rightCol = `<div class="bold">${fmtNum(sew.cost)} ₽</div>`;
  }
  return `
    <div class="table-row">
      <div><div class="bold">${esc(sew.label || "🚰 Водоотведение")}</div><div class="small muted">${subline}</div></div>
      ${rightCol}
    </div>`;
}

function parsePeriodLabelYearMonth(periodLabel) {
  const m = String(periodLabel || "").trim().match(/^([А-Яа-яЁё]+)\s+(\d{4})$/);
  if (!m) return null;
  const month = MONTH_FULL_RU_TO_NUM[m[1]];
  const year = Number(m[2]);
  if (!month || !Number.isInteger(year)) return null;
  return { year, month };
}

function statisticsRowsHtml(billing, mode) {
  const meterList = Object.values(billing?.meters || {});
  const isIrrAfterCold = billing?.irrigation_mode === "after_cold" && Boolean(billing?.meters?.irrigation);
  const rows = [];

  const pushMeterRow = (m) => {
    const label = m.meter_type === "t" ? "⚡ Электричество" : (m.label || m.meter_type);
    const unit = m.unit || "";
    const isAfterColdIrr = m.meter_type === "irrigation" && isIrrAfterCold;
    const subParts = [];
    let rightHtml;

    if (!m.submitted) {
      subParts.push("Не подано");
      if (mode === "cost") {
        rightHtml = isAfterColdIrr
          ? `<span class="small muted">в ХВС</span>`
          : `<span class="small muted">0 ₽</span>`;
      } else {
        rightHtml = `<span class="small muted">0 ${esc(unit)}</span>`;
      }
    } else if (!m.has_base) {
      subParts.push("Нет начального показания");
      rightHtml = `<span class="small muted">—</span>`;
    } else if (mode === "cost") {
      if (isAfterColdIrr) {
        subParts.push(`расход ${fmtNum(m.consumption)} ${unit}, по тарифу ХВС`);
        rightHtml = `<span class="small muted">в ХВС</span>`;
      } else if (!m.has_tariff) {
        subParts.push("Не задан тариф");
        rightHtml = `<span class="small muted">—</span>`;
      } else {
        if (m.replaced) subParts.push("замена счётчика");
        rightHtml = `<div class="bold">${fmtNum(m.cost)} ₽</div>`;
      }
    } else {
      if (isAfterColdIrr) subParts.push("вычет из водоотведения");
      if (m.replaced) subParts.push("замена счётчика");
      rightHtml = `<div class="bold">${fmtNum(m.consumption)} ${esc(unit)}</div>`;
    }

    rows.push(`
      <div class="table-row">
        <div>
          <div class="bold">${esc(label)}</div>
          ${subParts.length ? `<div class="small muted">${esc(subParts.join(" · "))}</div>` : ""}
        </div>
        ${rightHtml}
      </div>`);
  };

  const pushSewerageRow = (sew) => {
    const label = sew.label || "🚰 Водоотведение";
    const subParts = [];
    let rightHtml;

    if (!sew.submitted) {
      subParts.push("Не подано");
      rightHtml = mode === "cost"
        ? `<span class="small muted">0 ₽</span>`
        : `<span class="small muted">0 м³</span>`;
    } else if (!sew.has_base) {
      subParts.push("Нет начального показания");
      rightHtml = `<span class="small muted">—</span>`;
    } else if (mode === "cost") {
      if (sew.has_tariff === false) {
        subParts.push("Не задан тариф");
        rightHtml = `<span class="small muted">—</span>`;
      } else {
        rightHtml = `<div class="bold">${fmtNum(sew.cost)} ₽</div>`;
      }
    } else {
      rightHtml = `<div class="bold">${fmtNum(sew.consumption)} м³</div>`;
    }

    rows.push(`
      <div class="table-row">
        <div>
          <div class="bold">${esc(label)}</div>
          ${subParts.length ? `<div class="small muted">${esc(subParts.join(" · "))}</div>` : ""}
        </div>
        ${rightHtml}
      </div>`);
  };

  let sewerageInserted = false;
  meterList.forEach((m, idx) => {
    pushMeterRow(m);
    const isDomWater = m.meter_type === "cold_water" || m.meter_type === "hot_water";
    const nextIsDomWater = meterList[idx + 1] && (meterList[idx + 1].meter_type === "cold_water" || meterList[idx + 1].meter_type === "hot_water");
    if (billing?.sewerage && isDomWater && !nextIsDomWater && !sewerageInserted) {
      pushSewerageRow(billing.sewerage);
      sewerageInserted = true;
    }
  });
  if (billing?.sewerage && !sewerageInserted) {
    pushSewerageRow(billing.sewerage);
  }

  if (mode === "cost" && billing?.housing_services) {
    for (const hs of Object.values(billing.housing_services)) {
      const hsSub = hs.submitted
        ? ""
        : (hs.fixed ? "Фиксированный тариф не задан" : "Не подано");
      const hsRight = hs.submitted
        ? `<div class="bold">${fmtNum(hs.amount)} ₽</div>`
        : `<span class="small muted">0 ₽</span>`;
      rows.push(`
        <div class="table-row">
          <div>
            <div class="bold">${esc(hs.label)}</div>
            ${hsSub ? `<div class="small muted">${esc(hsSub)}</div>` : ""}
          </div>
          ${hsRight}
        </div>`);
    }
  }

  if (!rows.length) {
    return `<p class="muted center">За выбранный месяц нет данных.</p>`;
  }

  if (mode === "cost" && billing?.grand_total !== undefined && billing?.grand_total !== null) {
    rows.push(`
      <div class="table-row stats-total-row">
        <div class="bold">💰 Итого</div>
        <div class="bold">${fmtNum(billing.grand_total)} ₽</div>
      </div>`);
  }

  const filteredReasons = (billing?.incomplete_reasons || []).filter(r => r !== "не все показания поданы");
  const incompleteBanner = filteredReasons.length
    ? `<div class="incomplete-banner">ℹ️ Предварительный расчёт: ${esc(filteredReasons.join(", "))}</div>`
    : "";

  return rows.join("") + incompleteBanner;
}

function _extractResourceEntry(billing, resourceId) {
  if (!billing) return null;
  if (resourceId === "sewerage") return billing.sewerage || null;
  if (billing.housing_services && billing.housing_services[resourceId]) {
    return { ...billing.housing_services[resourceId], is_service: true };
  }
  return (billing.meters && billing.meters[resourceId]) || null;
}

function _formatDeltaBadge(prevVal, curVal, unit) {
  if (prevVal === null || prevVal === undefined || curVal === null || curVal === undefined) {
    return `<span class="stats-compare-delta flat">—</span>`;
  }
  const diff = curVal - prevVal;
  if (diff === 0) {
    return `<span class="stats-compare-delta flat">0 ${esc(unit)}</span>`;
  }
  const sign = diff > 0 ? "+" : "−";
  const absDiff = Math.abs(diff);
  const pct = prevVal > 0 ? ` (${sign}${Math.round((absDiff / prevVal) * 100)}%)` : "";
  const cls = diff > 0 ? "up" : "down";
  return `<span class="stats-compare-delta ${cls}">${sign}${fmtNum(absDiff)} ${esc(unit)}${pct}</span>`;
}

function renderYoYComparisonHtml(statsData, monthKey, mode) {
  const [yStr, mStr] = String(monthKey || "").split("-");
  const curY = Number(yStr) || statsData.current_year;
  const curM = Number(mStr) || statsData.current_month;
  const prevY = curY - 1;
  const curKey = `${curY}-${curM}`;
  const prevKey = `${prevY}-${curM}`;

  const curBill = statsData.monthly?.[curKey] || null;
  const prevBill = statsData.monthly?.[prevKey] || null;
  const curTitle = `${MONTH_FULL_RU[curM] || curM} ${curY}`;
  const prevTitle = `${MONTH_FULL_RU[curM] || curM} ${prevY}`;

  if (!curBill && !prevBill) {
    return `<p class="muted center">Нет данных для сравнения.</p>`;
  }

  const resources = statsData.available_resources || [];
  const isIrrAfterCold = (curBill?.irrigation_mode || prevBill?.irrigation_mode || statsData.irrigation_mode) === "after_cold";
  const rows = [];

  for (const res of resources) {
    if (res.is_service && mode !== "cost") continue;
    const cm = _extractResourceEntry(curBill, res.id);
    const pm = _extractResourceEntry(prevBill, res.id);
    if (!cm && !pm) continue;

    const isAfterColdIrr = res.id === "irrigation" && isIrrAfterCold;
    const unit = mode === "cost" ? "₽" : (res.unit || "");

    const getVal = (entry) => {
      if (!entry || !entry.submitted) return null;
      if (entry.is_service || res.is_service) {
        return entry.cost ?? entry.amount ?? 0;
      }
      if (!entry.has_base) return null;
      if (mode === "cost") {
        if (isAfterColdIrr) return null;
        if (entry.has_tariff === false) return null;
        return entry.cost;
      }
      return entry.consumption;
    };

    const pVal = getVal(pm);
    const cVal = getVal(cm);
    const pTxt = isAfterColdIrr && mode === "cost"
      ? "в ХВС"
      : (pVal !== null ? `${fmtNum(pVal)} ${unit}` : "нет данных");
    const cTxt = isAfterColdIrr && mode === "cost"
      ? "в ХВС"
      : (cVal !== null ? `${fmtNum(cVal)} ${unit}` : "нет данных");

    rows.push(`
      <div class="table-row">
        <div>
          <div class="bold">${esc(res.label)}</div>
          <div class="small muted">${prevY}: ${esc(pTxt)} → ${curY}: <b>${esc(cTxt)}</b></div>
        </div>
        ${isAfterColdIrr && mode === "cost" ? `<span class="small muted">в ХВС</span>` : _formatDeltaBadge(pVal, cVal, unit)}
      </div>`);
  }

  if (mode === "cost") {
    const hasAnyBillData = (b) => Boolean(b && (
      Object.values(b.meters || {}).some(m => m.submitted) ||
      Object.values(b.housing_services || {}).some(s => s.submitted)
    ));
    const pTot = hasAnyBillData(prevBill) ? prevBill.grand_total : null;
    const cTot = hasAnyBillData(curBill) ? curBill.grand_total : null;
    rows.push(`
      <div class="table-row stats-total-row">
        <div>
          <div class="bold">💰 Итого</div>
          <div class="small muted">${prevY}: ${pTot !== null ? `${fmtNum(pTot)} ₽` : "нет данных"} → ${curY}: <b>${cTot !== null ? `${fmtNum(cTot)} ₽` : "нет данных"}</b></div>
        </div>
        ${_formatDeltaBadge(pTot, cTot, "₽")}
      </div>`);
  }

  const isTenant = state.user?.role === "tenant";
  const noPrevHint = !prevBill
    ? (isTenant
        ? `<div class="incomplete-banner">ℹ️ За ${esc(prevTitle)} показания не внесены.</div>`
        : `<div class="incomplete-banner">ℹ️ За ${esc(prevTitle)} показания не внесены. Вы можете добавить их через «🌆 Недвижимость → 📏 Начальные показания → 📜 История показаний».</div>`)
    : "";

  return `
    <div class="small muted">Сравнение: <b>${esc(curTitle)}</b> с <b>${esc(prevTitle)}</b></div>
    <div class="mt-8">${rows.join("") || '<p class="muted center">Нет данных для сравнения.</p>'}</div>
    ${noPrevHint}
  `;
}

function renderResourceSeriesHtml(statsData, resourceId, scope, selectedYear, mode) {
  const resMeta = (statsData.available_resources || []).find(r => r.id === resourceId);
  if (!resMeta) {
    return `<p class="muted center">Нет подключённых ресурсов для отображения.</p>`;
  }

  const isIrrAfterCold = resourceId === "irrigation" && statsData.irrigation_mode === "after_cold";
  const entries = [];

  if (scope === "year") {
    for (let m = 1; m <= 12; m++) {
      const key = `${selectedYear}-${m}`;
      const bill = statsData.monthly?.[key] || null;
      const rec = _extractResourceEntry(bill, resourceId);
      entries.push({
        label: MONTH_FULL_RU[m],
        year: selectedYear,
        month: m,
        rec,
        hasBill: Boolean(bill),
      });
    }
  } else {
    // "all": chronological ascending across all observed months
    const ascMonths = (statsData.months || []).slice().sort((a, b) => (a.year - b.year) || (a.month - b.month));
    for (const item of ascMonths) {
      const key = `${item.year}-${item.month}`;
      const bill = statsData.monthly?.[key] || null;
      const rec = _extractResourceEntry(bill, resourceId);
      entries.push({
        label: `${MONTH_RU[item.month]} ${item.year}`,
        year: item.year,
        month: item.month,
        rec,
        hasBill: Boolean(bill),
      });
    }
  }

  const unit = mode === "cost" ? "₽" : (resMeta.unit || "");
  let maxVal = 0;
  let totalUnits = 0;
  let totalCost = 0;
  let submittedCount = 0;

  const isServiceRes = Boolean(resMeta.is_service);
  for (const e of entries) {
    const r = e.rec;
    if (isServiceRes) {
      if (r && r.submitted) {
        submittedCount++;
        const amt = r.cost ?? r.amount ?? 0;
        totalCost += amt;
        if (amt > maxVal) maxVal = amt;
      }
      continue;
    }
    if (r && r.submitted && r.has_base) {
      submittedCount++;
      totalUnits += (r.consumption || 0);
      if (!isIrrAfterCold && r.has_tariff !== false) {
        totalCost += (r.cost || 0);
      }
      const v = mode === "cost"
        ? (!isIrrAfterCold && r.has_tariff !== false ? (r.cost || 0) : 0)
        : (r.consumption || 0);
      if (v > maxVal) maxVal = v;
    }
  }

  const rowsHtml = entries.map(e => {
    const r = e.rec;
    let rightHtml = `<span class="small muted">—</span>`;
    let subline = "Нет данных";
    let barVal = 0;

    if (isServiceRes) {
      if (r && r.submitted) {
        const amt = r.cost ?? r.amount ?? 0;
        subline = "";
        rightHtml = `<div class="bold">${fmtNum(amt)} ₽</div>`;
        barVal = amt;
      }
    } else if (r && r.submitted) {
      if (!r.has_base) {
        subline = "Нет начального показания";
      } else if (mode === "cost") {
        if (isIrrAfterCold) {
          subline = `расход ${fmtNum(r.consumption)} ${resMeta.unit}, по тарифу ХВС`;
          rightHtml = `<span class="small muted">в ХВС</span>`;
        } else if (r.has_tariff === false) {
          subline = `расход ${fmtNum(r.consumption)} ${resMeta.unit} · тариф не задан`;
          rightHtml = `<span class="small muted">—</span>`;
        } else {
          const tfPart = r.tariff !== null && r.tariff !== undefined ? `тариф ${fmtNum(r.tariff)} ₽` : "";
          subline = [`расход ${fmtNum(r.consumption)} ${resMeta.unit}`, tfPart].filter(Boolean).join(" · ");
          rightHtml = `<div class="bold">${fmtNum(r.cost)} ₽</div>`;
          barVal = r.cost || 0;
        }
      } else {
        const tfPart = !isIrrAfterCold && r.tariff !== null && r.tariff !== undefined
          ? `тариф ${fmtNum(r.tariff)} ₽`
          : (isIrrAfterCold ? "вычет из водоотведения" : "");
        const costPart = !isIrrAfterCold && r.has_tariff !== false ? `${fmtNum(r.cost)} ₽` : "";
        subline = [tfPart, costPart].filter(Boolean).join(" · ") || "Подано";
        rightHtml = `<div class="bold">${fmtNum(r.consumption)} ${esc(resMeta.unit)}</div>`;
        barVal = r.consumption || 0;
      }
    }

    const barPct = maxVal > 0 && barVal > 0 ? Math.max(4, Math.round((barVal / maxVal) * 100)) : 0;
    const barHtml = barPct > 0
      ? `<div class="stats-bar-wrap"><div class="stats-bar-fill" style="width:${barPct}%"></div></div>`
      : "";

    return `
      <div class="table-row">
        <div style="flex:1;min-width:0">
          <div class="bold">${esc(e.label)}</div>
          ${subline ? `<div class="small muted">${esc(subline)}</div>` : ""}
          ${barHtml}
        </div>
        <div style="margin-left:8px;text-align:right">${rightHtml}</div>
      </div>`;
  }).join("");

  const totalTitle = scope === "year" ? `Итого за ${selectedYear} год` : "Итого за весь период";
  const totalValue = isServiceRes
    ? `${fmtNum(totalCost)} ₽`
    : (mode === "cost"
        ? (isIrrAfterCold ? "в ХВС" : `${fmtNum(totalCost)} ₽`)
        : `${fmtNum(totalUnits)} ${resMeta.unit}`);
  const totalSub = isServiceRes
    ? `Месяцев с данными: ${submittedCount}`
    : (mode === "cost"
        ? `Расход: ${fmtNum(totalUnits)} ${resMeta.unit} · месяцев с данными: ${submittedCount}`
        : (!isIrrAfterCold ? `Стоимость: ${fmtNum(totalCost)} ₽ · месяцев с данными: ${submittedCount}` : `Месяцев с данными: ${submittedCount}`));

  return `
    <div class="stats-scroll-box">${rowsHtml || '<p class="muted center">Нет данных.</p>'}</div>
    <div class="table-row stats-total-row">
      <div>
        <div class="bold">${esc(totalTitle)}</div>
        <div class="small muted">${esc(totalSub)}</div>
      </div>
      <div class="bold">${esc(totalValue)}</div>
    </div>
  `;
}

async function openStatisticsCompareModal(aptId, initialMonthKey = "", initialMode = "volume") {
  const aptObj = state.apartments.find(a => a.id === aptId) || state.aptDetail?.apartment;
  if (!aptId) return;

  haptic("light");
  const openSeq = ++state.statsReqSeq;
  let activeScope = "yoy"; // "yoy" | "year" | "all"
  let activeMode = initialMode === "cost" ? "cost" : "volume";

  openModal(`📊 Сравнение — ${propShort(aptObj)}`, `
    <div id="stats-compare-body">
      <div class="stats-loading-inline">
        <span class="spinner"></span>
        <span>Загружаю аналитику...</span>
      </div>
    </div>
  `, [
    {
      label: "← Назад к статистике",
      cls: "btn-secondary",
      onClick: () => {
        closeModal(true);
        openStatistics(aptId);
        return false;
      },
    },
    { label: "Закрыть", cls: "btn-secondary" },
  ], { stackActions: true });

  try {
    const statsData = await api(`/api/apartments/${aptId}/statistics`);
    if (openSeq !== state.statsReqSeq) return;
    const container = document.getElementById("stats-compare-body");
    if (!container) return;

    const months = statsData.months || [];
    const defaultCurKey = `${statsData.current_year}-${statsData.current_month}`;
    let activeMonthKey = initialMonthKey && statsData.monthly?.[initialMonthKey]
      ? initialMonthKey
      : (months.length ? `${months[0].year}-${months[0].month}` : defaultCurKey);
    const years = statsData.available_years?.length ? statsData.available_years : [statsData.current_year];
    let activeYear = years[0];
    const resources = statsData.available_resources || [];
    let activeResource = resources[0]?.id || "";

    const monthOptsHtml = months.map(m => {
      const k = `${m.year}-${m.month}`;
      return `<option value="${k}" ${k === activeMonthKey ? "selected" : ""}>${MONTH_FULL_RU[m.month]} ${m.year}</option>`;
    }).join("");
    const yearOptsHtml = years.map(y =>
      `<option value="${y}" ${y === activeYear ? "selected" : ""}>${y} год</option>`
    ).join("");
    const resourceOptsHtml = resources.map(r =>
      `<option value="${r.id}" ${r.id === activeResource ? "selected" : ""}>${esc(r.label)}</option>`
    ).join("");

    container.innerHTML = `
      <div class="subtabs" id="stats-scope-tabs">
        <button type="button" class="subtab active" data-scope="yoy">📅 Год к году</button>
        <button type="button" class="subtab" data-scope="year">📆 За год</button>
        <button type="button" class="subtab" data-scope="all">📈 Все данные</button>
      </div>
      <div class="subtabs" id="stats-cmp-mode-tabs">
        <button type="button" class="subtab ${activeMode === "volume" ? "active" : ""}" data-cmp-mode="volume">📏 В единицах</button>
        <button type="button" class="subtab ${activeMode === "cost" ? "active" : ""}" data-cmp-mode="cost">💰 В рублях</button>
      </div>
      <div id="stats-cmp-month-wrap" class="field">
        <label for="stats-cmp-month">Месяц (сравнение с прошлым годом)</label>
        <select id="stats-cmp-month">${monthOptsHtml}</select>
      </div>
      <div id="stats-cmp-resource-wrap" class="field hidden">
        <label for="stats-cmp-resource">Вид ресурса</label>
        <select id="stats-cmp-resource">${resourceOptsHtml}</select>
      </div>
      <div id="stats-cmp-year-wrap" class="field hidden">
        <label for="stats-cmp-year">Год (Январь — Декабрь)</label>
        <select id="stats-cmp-year">${yearOptsHtml}</select>
      </div>
      <div id="stats-compare-content" class="mt-8"></div>
    `;

    const renderCompareContent = () => {
      const monthWrap = document.getElementById("stats-cmp-month-wrap");
      const resWrap = document.getElementById("stats-cmp-resource-wrap");
      const yearWrap = document.getElementById("stats-cmp-year-wrap");
      const out = document.getElementById("stats-compare-content");
      if (!out) return;

      monthWrap?.classList.toggle("hidden", activeScope !== "yoy");
      resWrap?.classList.toggle("hidden", activeScope === "yoy");
      yearWrap?.classList.toggle("hidden", activeScope !== "year");

      if (activeScope === "yoy") {
        out.innerHTML = renderYoYComparisonHtml(statsData, activeMonthKey, activeMode);
      } else {
        out.innerHTML = renderResourceSeriesHtml(statsData, activeResource, activeScope, activeYear, activeMode);
      }
    };

    document.querySelectorAll("#stats-scope-tabs [data-scope]").forEach(btn => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.scope;
        if (!next || next === activeScope) return;
        haptic("light");
        activeScope = next;
        document.querySelectorAll("#stats-scope-tabs [data-scope]").forEach(b => b.classList.toggle("active", b === btn));
        renderCompareContent();
      });
    });

    document.querySelectorAll("#stats-cmp-mode-tabs [data-cmp-mode]").forEach(btn => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.cmpMode;
        if (!next || next === activeMode) return;
        haptic("light");
        activeMode = next;
        document.querySelectorAll("#stats-cmp-mode-tabs [data-cmp-mode]").forEach(b => b.classList.toggle("active", b === btn));
        renderCompareContent();
      });
    });

    document.getElementById("stats-cmp-month")?.addEventListener("change", (e) => {
      activeMonthKey = e.target.value;
      renderCompareContent();
    });
    document.getElementById("stats-cmp-resource")?.addEventListener("change", (e) => {
      activeResource = e.target.value;
      renderCompareContent();
    });
    document.getElementById("stats-cmp-year")?.addEventListener("change", (e) => {
      activeYear = Number(e.target.value);
      renderCompareContent();
    });

    renderCompareContent();
  } catch (err) {
    if (openSeq !== state.statsReqSeq) return;
    const container = document.getElementById("stats-compare-body");
    if (container) {
      container.innerHTML = `<p class="small muted center">⚠️ ${esc(err.message || "Не удалось загрузить сравнение")}</p>`;
    }
    showToast("❌ " + (err.message || "Не удалось загрузить сравнение"), "error");
  }
}

async function openStatistics(overrideAptId = null) {
  let activeAptId = overrideAptId || state.selectedAptId;
  const initialApt = state.apartments.find(a => a.id === activeAptId) || state.aptDetail?.apartment;
  if (!activeAptId || !initialApt) return;

  haptic("light");
  const openSeq = ++state.statsReqSeq;
  const canPickProperty = state.user?.role !== "tenant" && state.apartments.length > 0;
  let currentMode = "volume";
  let currentMonthKey = "";
  let aptLoadSeq = 0;
  let monthReqSeq = 0;
  let billingCache = new Map();

  const aptPickerHtml = canPickProperty
    ? `
      <div class="field">
        <label for="stats-apt">Объект недвижимости</label>
        <select id="stats-apt">
          ${state.apartments.map(a => `<option value="${a.id}" ${a.id === activeAptId ? "selected" : ""}>${esc(propIcon(a))} ${esc(propShort(a))}</option>`).join("")}
        </select>
      </div>`
    : "";

  openModal(`📈 Статистика — ${propShort(initialApt)}`, `
    ${aptPickerHtml}
    <div id="stats-modal-body">
      <div class="stats-loading-inline">
        <span class="spinner"></span>
        <span>Загружаю статистику...</span>
      </div>
    </div>
  `, [
    {
      id: "btn-stats-compare",
      label: "📊 Сравнить с предыдущим периодом",
      onClick: () => {
        closeModal(true);
        openStatisticsCompareModal(activeAptId, currentMonthKey, currentMode);
        return false;
      },
    },
    { label: "Закрыть", cls: "btn-secondary" },
  ], { stackActions: true });

  const renderRowsFromCache = () => {
    const periodEl = document.getElementById("stats-period");
    const rowsEl = document.getElementById("stats-rows");
    if (!rowsEl) return;
    const billing = billingCache.get(currentMonthKey);
    if (!billing) return;
    if (periodEl) periodEl.textContent = billing.period_label || "";
    rowsEl.innerHTML = statisticsRowsHtml(billing, currentMode);
  };

  const loadForApartment = async (targetAptId) => {
    activeAptId = targetAptId;
    const curAptObj = state.apartments.find(a => a.id === targetAptId) || initialApt;
    const titleEl = document.getElementById("modal-title");
    if (titleEl && curAptObj) titleEl.textContent = `📈 Статистика — ${propShort(curAptObj)}`;

    const myAptSeq = ++aptLoadSeq;
    billingCache = new Map();
    const container = document.getElementById("stats-modal-body");
    if (container) {
      container.innerHTML = `
        <div class="stats-loading-inline">
          <span class="spinner"></span>
          <span>Загружаю статистику...</span>
        </div>`;
    }

    try {
      const data = await api(`/api/apartments/${targetAptId}/history`);
      if (openSeq !== state.statsReqSeq || myAptSeq !== aptLoadSeq) return;
      const box = document.getElementById("stats-modal-body");
      if (!box) return;

      const rawMonths = Array.isArray(data.months) ? data.months : [];
      const curPeriod = parsePeriodLabelYearMonth(data.billing?.period_label);
      const monthsList = [];

      if (curPeriod) {
        const curKey = `${curPeriod.year}-${curPeriod.month}`;
        if (data.billing) billingCache.set(curKey, data.billing);
        const hasCurInRaw = rawMonths.some(m => m.year === curPeriod.year && m.month === curPeriod.month);
        if (!hasCurInRaw) {
          monthsList.push({ year: curPeriod.year, month: curPeriod.month, label: `${MONTH_RU[curPeriod.month]} ${curPeriod.year} (текущий)` });
        }
      } else if (data.billing) {
        billingCache.set("", data.billing);
      }

      for (const m of rawMonths) {
        monthsList.push({
          year: m.year,
          month: m.month,
          label: `${MONTH_RU[m.month]} ${m.year}`,
        });
      }

      if (!monthsList.length) {
        monthsList.push({ year: null, month: null, label: data.billing?.period_label || "Текущий месяц" });
        if (data.billing) billingCache.set("", data.billing);
      }

      currentMonthKey = monthsList[0].year ? `${monthsList[0].year}-${monthsList[0].month}` : "";
      const monthOptionsHtml = monthsList.map(m => {
        const key = m.year ? `${m.year}-${m.month}` : "";
        return `<option value="${key}" ${key === currentMonthKey ? "selected" : ""}>${esc(m.label)}</option>`;
      }).join("");

      box.innerHTML = `
        <div class="field">
          <label for="stats-month">Месяц</label>
          <select id="stats-month">${monthOptionsHtml}</select>
        </div>
        <div class="subtabs" id="stats-mode-tabs">
          <button type="button" class="subtab ${currentMode === "volume" ? "active" : ""}" data-stats-mode="volume">📏 В единицах</button>
          <button type="button" class="subtab ${currentMode === "cost" ? "active" : ""}" data-stats-mode="cost">💰 В рублях</button>
        </div>
        <div id="stats-period" class="small muted"></div>
        <div id="stats-rows" class="mt-8"></div>
      `;

      const loadMonthBilling = async (key) => {
        currentMonthKey = key;
        if (billingCache.has(key)) {
          renderRowsFromCache();
          return;
        }
        const reqId = ++monthReqSeq;
        const rowsEl = document.getElementById("stats-rows");
        if (rowsEl) {
          rowsEl.innerHTML = `
            <div class="stats-loading-inline">
              <span class="spinner"></span>
              <span>Загружаю данные за месяц...</span>
            </div>`;
        }
        try {
          const [year, month] = key.split("-");
          const resp = await api(`/api/apartments/${targetAptId}/history?year=${year}&month=${month}`);
          if (openSeq !== state.statsReqSeq || myAptSeq !== aptLoadSeq || reqId !== monthReqSeq || key !== currentMonthKey) return;
          billingCache.set(key, resp.billing);
          renderRowsFromCache();
        } catch (err) {
          if (openSeq !== state.statsReqSeq || myAptSeq !== aptLoadSeq || reqId !== monthReqSeq) return;
          showToast("❌ " + (err.message || "Не удалось загрузить статистику"), "error");
          const curRowsEl = document.getElementById("stats-rows");
          if (curRowsEl) {
            curRowsEl.innerHTML = `<p class="small muted center">⚠️ ${esc(err.message || "Ошибка загрузки")}</p>`;
          }
        }
      };

      document.getElementById("stats-month")?.addEventListener("change", (e) => {
        haptic("light");
        loadMonthBilling(e.target.value);
      });

      document.querySelectorAll("#stats-mode-tabs [data-stats-mode]").forEach(btn => {
        btn.addEventListener("click", () => {
          const nextMode = btn.dataset.statsMode;
          if (!nextMode || nextMode === currentMode) return;
          haptic("light");
          currentMode = nextMode;
          document.querySelectorAll("#stats-mode-tabs [data-stats-mode]").forEach(b => {
            b.classList.toggle("active", b === btn);
          });
          renderRowsFromCache();
        });
      });

      await loadMonthBilling(currentMonthKey);
    } catch (err) {
      if (openSeq !== state.statsReqSeq || myAptSeq !== aptLoadSeq) return;
      const box = document.getElementById("stats-modal-body");
      if (box) {
        box.innerHTML = `<p class="small muted center">⚠️ ${esc(err.message || "Не удалось загрузить статистику")}</p>`;
      }
      showToast("❌ " + (err.message || "Не удалось загрузить статистику"), "error");
    }
  };

  document.getElementById("stats-apt")?.addEventListener("change", (e) => {
    haptic("light");
    const nextId = Number(e.target.value);
    if (nextId) loadForApartment(nextId);
  });

  await loadForApartment(activeAptId);
}

function renderDashboard(root) {
  const isTenant = state.user.role === "tenant";
  if (!state.aptDetail) {
    const canCreate = !isTenant;
    root.innerHTML = `
      <div class="card center">
        <h3>Объекты недвижимости не найдены</h3>
        <p class="muted">Добавьте первый объект (квартиру, дом или дачу), чтобы начать учёт.</p>
        ${canCreate ? `<button class="btn mt-8" id="go-create-apt">➕ Добавить объект</button>` : ""}
      </div>`;
    document.getElementById("go-create-apt")?.addEventListener("click", () => { state.activeTab = "apartments"; renderTab(); });
    mountAiHelpButton(root, "dashboard");
    return;
  }

  const { apartment: apt, billing, tenants } = state.aptDetail;
  const enabled = new Set(getEnabledMeters(apt));
  const groups = getEnabledGroups(apt);
  const hasDomesticWater = enabled.has("cold_water") || enabled.has("hot_water");
  const hasIrrigation = enabled.has("irrigation");

  const irrMode = billing.irrigation_mode || apt.irrigation_mode || "parallel";
  const meterRows = [];
  let sewerageInserted = false;
  const meterList = Object.values(billing.meters);
  meterList.forEach((m, idx) => {
    meterRows.push(renderMeterRow(m, false, irrMode));
    const isDomWater = m.meter_type === "cold_water" || m.meter_type === "hot_water";
    const nextIsDomWater = meterList[idx + 1] && (meterList[idx + 1].meter_type === "cold_water" || meterList[idx + 1].meter_type === "hot_water");
    if (billing.sewerage && isDomWater && !nextIsDomWater && !sewerageInserted) {
      meterRows.push(renderSewerageRow(billing.sewerage, billing));
      sewerageInserted = true;
    }
  });
  if (billing.sewerage && !sewerageInserted) {
    meterRows.push(renderSewerageRow(billing.sewerage, billing));
  }
  const rows = meterRows.join("");

  const statBoxes = [];
  if (hasDomesticWater) {
    statBoxes.push(`<div class="stat-box"><div class="label">💧 Вода</div><div class="val">${fmtNum(billing.water_total)} ₽</div></div>`);
  }
  if (billing.sewerage) {
    statBoxes.push(`<div class="stat-box"><div class="label">🚰 Водоотведение</div><div class="val">${fmtNum(billing.sewerage_total)} ₽</div></div>`);
  }
  if (hasIrrigation && irrMode !== "after_cold") {
    statBoxes.push(`<div class="stat-box"><div class="label">🌱 Полив</div><div class="val">${fmtNum(billing.irrigation_total || 0)} ₽</div></div>`);
  }
  if (groups.includes("electricity")) {
    statBoxes.push(`<div class="stat-box"><div class="label">⚡ Электричество</div><div class="val">${fmtNum(billing.electricity_total)} ₽</div></div>`);
  }
  if (groups.includes("gas")) {
    statBoxes.push(`<div class="stat-box"><div class="label">🔥 Газ</div><div class="val">${fmtNum(billing.gas_total)} ₽</div></div>`);
  }
  const housingServicesList = !isTenant ? Object.values(billing.housing_services || {}) : [];
  for (const hs of housingServicesList) {
    const boxLabel = hs.label;
    statBoxes.push(`<div class="stat-box"><div class="label">${esc(boxLabel)}</div><div class="val">${fmtNum(hs.amount)} ₽</div></div>`);
  }
  const isTotalWide = statBoxes.length >= 2 && statBoxes.length % 2 === 0;
  statBoxes.push(`<div class="stat-box ${isTotalWide ? "stat-box-wide" : ""}"><div class="label">💰 Итого</div><div class="val">${fmtNum(billing.grand_total)} ₽</div></div>`);
  const statGridClass = statBoxes.length >= 2 ? "grid-2" : "";

  const housingCardHtml = housingServicesList.length
    ? `
      <div class="card" id="housing-services-overview-card">
        <h3>🏢 Капремонт, вывоз мусора, Управляющая компания</h3>
        ${housingServicesList.map(hs => {
          let subline;
          if (hs.fixed) {
            subline = hs.submitted ? "Фиксированный тариф" : "Фиксированный тариф не задан";
          } else if (hs.submitted) {
            subline = "Подано в этом месяце";
          } else if (hs.reference_amount !== null && hs.reference_amount !== undefined) {
            subline = `Ещё не подано (ориентир: ${fmtNum(hs.reference_amount)} ₽)`;
          } else {
            subline = "Ещё не подано";
          }
          const rightVal = hs.submitted
            ? `<div class="bold">${fmtNum(hs.amount)} ₽</div>`
            : `<span class="small muted">0 ₽</span>`;
          return `
            <div class="table-row">
              <div>
                <div class="bold">${esc(hs.label)}</div>
                <div class="small muted">${esc(subline)}</div>
              </div>
              ${rightVal}
            </div>`;
        }).join("")}
      </div>`
    : "";

  const rented = isPropertyRented(apt);
  const statusPillHtml = !isTenant && rented
    ? `<span class="pill ok">👤 Аренда</span>`
    : "";

  const contractExists = hasContract(apt);
  const contractLineHtml = contractExists
    ? (isTenant
        ? formatTenantContractLine(apt)
        : `📄 Договор: ${esc(apt.agreement_no || "—")} · ${fmtDate(apt.agreement_date_start)} — ${fmtDate(apt.agreement_date_finish)}`)
    : "";

  const visibleIncompleteReasons = (billing.incomplete_reasons || []).filter(r => r !== "не все показания поданы");
  const incompleteBannerHtml = visibleIncompleteReasons.length
    ? `<div class="incomplete-banner">ℹ️ Предварительный расчёт: ${esc(visibleIncompleteReasons.join(", "))}</div>`
    : "";

  const showDashChips = state.apartments.length > 0 && (!isTenant || state.apartments.length > 1);
  const dashChipsHtml = showDashChips
    ? `
      <div class="card">
        <div id="dash-apt-chips-list" class="apt-chips-list">
          ${state.apartments.map(a => `
            <button type="button" class="btn btn-sm apt-chip ${a.id === state.selectedAptId ? "" : "btn-secondary"}" data-apt="${a.id}">
              ${esc(propIcon(a))} ${esc(propShort(a))}${!isTenant && isPropertyRented(a) ? " 👤" : ""}${a.has_overdue_meters ? '<span class="overdue-dot" title="Есть неподанные в срок счётчики">🟡</span>' : ""}
            </button>`).join("")}
        </div>
      </div>`
    : "";

  root.innerHTML = `
    ${dashChipsHtml}
    <div class="card">
      <div class="row-between">
        <h2>${esc(propIcon(apt))} ${esc(propTitle(apt))}</h2>
        ${statusPillHtml}
      </div>
      ${contractLineHtml ? `<div class="small muted">${contractLineHtml}</div>` : ""}
      ${!isTenant && tenants.length ? `<div class="small muted mt-8">Наниматели: ${tenants.map(t => esc(t.name || t.telegram_id)).join(", ")}</div>` : ""}
      ${statBoxes.length ? `<div class="${statGridClass} mt-12">${statBoxes.join("")}</div>` : ""}
      ${incompleteBannerHtml}
    </div>
    <div class="card">
      <h3>📊 Расход за ${esc(billing.period_label)}</h3>
      ${rows || `<p class="small muted">Нет подключённых счётчиков.</p>`}
    </div>
    ${housingCardHtml}
    <div class="card">
      <button type="button" class="btn btn-secondary" id="open-statistics">📈 Статистика</button>
    </div>
  `;

  const dashChipsContainer = document.getElementById("dash-apt-chips-list");
  if (!isTenant && state.apartments.length > 1 && dashChipsContainer) {
    initPropertyDragAndDrop(dashChipsContainer, root);
  }
  dashChipsContainer?.querySelectorAll("[data-apt]").forEach(btn => {
    btn.onclick = () => {
      if (dashChipsContainer.dataset.justDragged === "1") return;
      selectApartment(Number(btn.dataset.apt));
    };
  });

  document.getElementById("open-statistics")?.addEventListener("click", () => openStatistics());
  mountAiHelpButton(root, "dashboard");
}

async function doExport(format, aptId) {
  try {
    showToast("Формирую файл...");
    await api("/api/export", { method: "POST", body: { format, apartment_id: aptId } });
    showToast("✅ Файл отправлен в чат бота!");
  } catch (err) { showToast("❌ " + err.message, "error"); }
}

function renderExportCardHtml(apt) {
  const fullLabel = apt ? propTitle(apt) : "";
  return `
    <div class="card">
      <h3>📤 Выгрузка базы данных</h3>
      ${apt ? `
        <div class="grid-2 mt-8">
          <button class="btn btn-secondary" id="exp-xlsx-one">📊 Excel ${esc(fullLabel)}</button>
          <button class="btn btn-secondary" id="exp-pdf-one">📄 PDF ${esc(fullLabel)}</button>
        </div>` : ""}
      <div class="grid-2 mt-8">
        <button class="btn btn-secondary" id="exp-xlsx-all">📦 Excel (все объекты)</button>
        <button class="btn btn-secondary" id="exp-pdf-all">📦 PDF (все объекты)</button>
      </div>
    </div>`;
}

function bindExportButtons(apt) {
  if (apt) {
    document.getElementById("exp-xlsx-one")?.addEventListener("click", () => doExport("excel", apt.id));
    document.getElementById("exp-pdf-one")?.addEventListener("click", () => doExport("pdf", apt.id));
  }
  document.getElementById("exp-xlsx-all")?.addEventListener("click", () => doExport("excel", null));
  document.getElementById("exp-pdf-all")?.addEventListener("click", () => doExport("pdf", null));
}

// ── Submit Readings (Подать) ──────────────────────────────────────────
function fmtPrevLabel(val, unit, tariff) {
  const p = val === null || val === undefined ? "не задано" : `<b>${fmtNum(val)}</b> ${unit}`;
  const isTenant = state.user?.role === "tenant";
  if (isTenant) return `предыдущее: ${p}`;
  const t = tariff === null || tariff === undefined ? "тариф не задан" : `тариф: ${fmtNum(tariff)} ₽`;
  return `предыдущее: ${p}, ${t}`;
}

function renderSubmit(root) {
  if (!state.aptDetail) {
    root.innerHTML = `<div class="card center muted">Сначала выберите или добавьте объект недвижимости.</div>`;
    mountAiHelpButton(root, "submit");
    return;
  }
  const { apartment: apt, prev_readings: prev, billing } = state.aptDetail;
  const tariffs = state.aptDetail.tariffs || {};
  const monthBaseInfo = state.aptDetail.month_base_info || {};
  const isTenant = state.user.role === "tenant";
  const enabled = getEnabledMeters(apt);
  const nonFixedHousing = !isTenant ? getNonFixedHousingServices(apt) : [];
  const groups = getEnabledGroups(apt).slice();
  if (nonFixedHousing.length > 0) {
    groups.push("housing");
  }
  if (!groups.length) {
    root.innerHTML = `<div class="card center muted">Для этого объекта не выбрано ни одного счётчика.</div>`;
    mountAiHelpButton(root, "submit");
    return;
  }
  if (!groups.includes(state.submitSubtab)) {
    state.submitSubtab = groups[0];
  }

  const elecBtnLabel = isTenant ? "✅ Сохранить показания электроэнергии" : "✅ Сохранить электричество";

  const groupDefs = {
    water: { label: "💧 Водомеры", btn: "✅ Сохранить показания воды", meters: METER_META.filter(m => m.group === "water" && enabled.includes(m.id)) },
    electricity: { label: "⚡ Электричество", btn: elecBtnLabel, meters: METER_META.filter(m => m.group === "electricity" && enabled.includes(m.id)) },
    gas: { label: "🔥 Газ", btn: "✅ Сохранить показания газа", meters: METER_META.filter(m => m.group === "gas" && enabled.includes(m.id)) },
    housing: { label: "🏢 Капремонт / УК", btn: "✅ Сохранить суммы", meters: [] },
  };

  const activeGroup = groupDefs[state.submitSubtab];
  const subtabsCls = groups.length >= 4 ? "subtabs subtabs-wrap" : "subtabs";
  const subtabsHtml = groups.length > 1
    ? `<div class="${subtabsCls}">${groups.map(g => `<button class="subtab ${state.submitSubtab === g ? "active" : ""}" data-sub="${g}">${groupDefs[g].label}</button>`).join("")}</div>`
    : "";

  if (state.submitSubtab === "housing") {
    const hTariffs = state.aptDetail.housing_tariffs || {};
    const hBilling = billing?.housing_services || {};
    const hPrev = state.aptDetail.housing_prev_charges || {};

    const hFieldsHtml = nonFixedHousing.map(svc => {
      const refVal = hTariffs[svc.id] ?? hPrev[svc.id] ?? null;
      const curRec = hBilling[svc.id];
      const infoParts = [];
      if (refVal !== null && refVal !== undefined) {
        infoParts.push(`ориентир: <b>${fmtNum(refVal)} ₽</b>`);
      } else {
        infoParts.push("ориентир не задан");
      }
      if (curRec && curRec.submitted) {
        infoParts.push(`в этом мес.: <b>${fmtNum(curRec.amount)} ₽</b>`);
      }
      const ph = refVal !== null && refVal !== undefined ? formatIntSpaces(refVal) : "Сумма в рублях";
      return `
        <div class="field">
          <label>${esc(svc.label)} (${infoParts.join(" · ")})</label>
          <input type="text" inputmode="decimal" autocomplete="off" id="in-hs-${svc.id}" placeholder="${esc(ph)}" />
        </div>`;
    }).join("");

    root.innerHTML = `
      <div class="card">
        <h2>Подача показаний — ${esc(propShort(apt))}</h2>
        ${subtabsHtml}
        ${hFieldsHtml}
        <div id="housing-preview" class="preview-box muted">Введите сумму в рублях (округляется до целых рублей).</div>
        <button class="btn" id="btn-submit-housing" disabled>✅ Сохранить суммы</button>
      </div>
      <div class="card"><button class="btn btn-secondary" id="open-photo-btn">📷 Отправить фото счётчиков</button></div>
    `;

    root.querySelectorAll("[data-sub]").forEach(btn => {
      btn.onclick = () => { state.submitSubtab = btn.dataset.sub; renderSubmit(root); };
    });
    document.getElementById("open-photo-btn")?.addEventListener("click", () => { state.activeTab = "photo"; renderTab(); });

    const submitHBtn = document.getElementById("btn-submit-housing");
    const previewEl = document.getElementById("housing-preview");
    let hSubmitting = false;

    const parseHousingAmount = (raw) => {
      const s = String(raw ?? "").trim().replace(/[\s\u00A0\u202F]+/g, "").replace(",", ".");
      if (!s) return { empty: true, ok: true, value: null };
      if (!/^\d+(\.\d+)?$/.test(s)) return { empty: false, ok: false, error: "Введите неотрицательное число" };
      const num = Number(s);
      if (!Number.isFinite(num) || num < 0 || num > 100000000) return { empty: false, ok: false, error: "Некорректная сумма" };
      return { empty: false, ok: true, value: Math.round(num), rawStr: s };
    };

    const updateHousingPreview = () => {
      if (hSubmitting) return;
      const parts = [];
      let sum = 0;
      for (const svc of nonFixedHousing) {
        const el = document.getElementById(`in-hs-${svc.id}`);
        const p = parseHousingAmount(el?.value);
        el?.classList.toggle("input-error", !p.empty && !p.ok);
        if (p.empty) continue;
        if (!p.ok) {
          if (previewEl) previewEl.innerHTML = `<span class="inline-error">${esc(svc.plain)}: ${esc(p.error)}</span>`;
          if (submitHBtn) submitHBtn.disabled = true;
          return;
        }
        parts.push(`${svc.short}: <b>${fmtNum(p.value)} ₽</b>`);
        sum += p.value;
      }
      if (!parts.length) {
        if (previewEl) previewEl.textContent = "Введите сумму в рублях (округляется до целых рублей).";
        if (submitHBtn) submitHBtn.disabled = true;
        return;
      }
      if (previewEl) previewEl.innerHTML = `К сохранению: ${parts.join(" · ")}<br>Итого по вводу: <b>${fmtNum(sum)} ₽</b>`;
      if (submitHBtn) submitHBtn.disabled = false;
    };

    nonFixedHousing.forEach(svc => {
      document.getElementById(`in-hs-${svc.id}`)?.addEventListener("input", updateHousingPreview);
    });

    const sendHousingCharges = async (payload, force = false) => {
      hSubmitting = true;
      if (submitHBtn) submitHBtn.disabled = true;
      try {
        const res = await api(`/api/apartments/${apt.id}/readings/housing`, {
          method: "POST",
          body: { ...payload, force },
        });
        if (res.needs_confirm) {
          hSubmitting = false;
          if (submitHBtn) submitHBtn.disabled = false;
          openModal("⚠️ Повторное внесение за этот месяц", `<p>${esc(res.warning)}</p>`, [
            {
              label: "Сохранить",
              onClick: () => sendHousingCharges(payload, true),
            },
            { label: "Отмена", cls: "btn-secondary" },
          ]);
          return;
        }
        showToast("✅ Суммы сохранены");
        await loadApartmentDetail(apt.id);
        if (state.selectedAptId === apt.id && state.activeTab === "submit") {
          state.activeTab = "dashboard";
          await renderTab();
        }
      } catch (err) {
        showToast("❌ " + err.message, "error");
        hSubmitting = false;
        updateHousingPreview();
      }
    };

    submitHBtn.onclick = () => {
      if (hSubmitting) return;
      const payload = {};
      for (const svc of nonFixedHousing) {
        const p = parseHousingAmount(document.getElementById(`in-hs-${svc.id}`)?.value);
        if (p.empty) continue;
        if (!p.ok) return showToast(`${svc.plain}: ${p.error}`, "error");
        payload[svc.id] = p.rawStr;
      }
      if (!Object.keys(payload).length) return showToast("Введите хотя бы одну сумму", "error");
      sendHousingCharges(payload, false);
    };
    mountAiHelpButton(root, "submit");
    return;
  }

  const isIrrAfterCold = apt.irrigation_mode === "after_cold";
  const fieldsHtml = activeGroup.meters.map(m => {
    let prevInfo;
    if (m.id === "irrigation" && isIrrAfterCold && !isTenant) {
      const pTxt = prev[m.id] === null || prev[m.id] === undefined ? "не задано" : `<b>${fmtNum(prev[m.id])}</b> ${m.unit}`;
      prevInfo = `предыдущее: ${pTxt}, по тарифу ХВС (вычет из водоотведения)`;
    } else {
      prevInfo = fmtPrevLabel(prev[m.id], m.unit, tariffs[m.id]);
    }
    return `
      <div class="field">
        <label>${esc(m.label)} (${prevInfo})</label>
        <input type="text" inputmode="numeric" autocomplete="off" class="int-mask" id="in-${m.id}" placeholder="${prev[m.id] !== null && prev[m.id] !== undefined ? esc(formatIntSpaces(prev[m.id])) : ""}" />
      </div>
    `;
  }).join("");

  root.innerHTML = `
    <div class="card">
      <h2>Подача показаний — ${esc(propShort(apt))}</h2>
      ${subtabsHtml}
      ${fieldsHtml}
      <div id="calc-preview" class="preview-box muted">Введите целые значения для предрасчёта.</div>
      <button class="btn" id="btn-submit-group" disabled>${activeGroup.btn}</button>
    </div>
    ${isTenant ? "" : `<div class="card"><button class="btn btn-secondary" id="open-photo-btn">📷 Отправить фото счётчиков</button></div>`}
  `;

  root.querySelectorAll("[data-sub]").forEach(btn => {
    btn.onclick = () => { state.submitSubtab = btn.dataset.sub; renderSubmit(root); };
  });
  document.getElementById("open-photo-btn")?.addEventListener("click", () => { state.activeTab = "photo"; renderTab(); });

  let activeSubmissionId = null;
  let formSubmitting = false;
  const submitBtn = document.getElementById("btn-submit-group");
  const boundAptId = apt.id;
  const boundGroup = state.submitSubtab;

  const setFormLocked = (locked) => {
    formSubmitting = locked;
    if (submitBtn) submitBtn.disabled = locked;
    activeGroup.meters.forEach(m => {
      const el = document.getElementById(`in-${m.id}`);
      if (el) el.disabled = locked;
    });
  };

  const updatePreview = () => {
    if (formSubmitting) return;
    activeSubmissionId = null;
    const box = document.getElementById("calc-preview");
    const entered = [];
    for (const m of activeGroup.meters) {
      const parsed = parseIntSpaces(document.getElementById(`in-${m.id}`).value);
      if (parsed.empty) continue;
      if (!parsed.ok) {
        box.innerHTML = `<span class="inline-error">${esc(m.plain)}: ${esc(parsed.error)}</span>`;
        if (submitBtn) submitBtn.disabled = true;
        return;
      }
      entered.push({ m, val: parsed.value });
    }
    if (!entered.length) {
      box.textContent = "Введите целые значения для предрасчёта.";
      if (submitBtn) submitBtn.disabled = true;
      return;
    }
    if (submitBtn) submitBtn.disabled = false;

    const deltaParts = [];
    const monthParts = [];
    let monthTotalCost = 0;
    let monthColdSum = 0;
    let monthHotSum = 0;
    let monthIrrDiff = 0;
    let hasColdInMonth = false;
    let hasDomWaterInMonth = false;
    let hasIrrInMonth = false;
    let missingBase = false;
    let missingTariff = false;
    let hasRepeatOrReplace = false;

    // P2-06: seed already-submitted meters of the SAME group (volumes AND costs)
    const enteredIds = new Set(entered.map(e => e.m.id));
    if (billing?.meters) {
      for (const gm of activeGroup.meters) {
        if (enteredIds.has(gm.id)) continue;
        const bm = billing.meters[gm.id];
        if (!bm || !bm.submitted) continue;
        if (!bm.has_base) {
          missingBase = true;
          continue;
        }
        if (gm.id === "cold_water") {
          monthColdSum += bm.consumption;
          hasColdInMonth = true;
          hasDomWaterInMonth = true;
        } else if (gm.id === "hot_water") {
          monthHotSum += bm.consumption;
          hasDomWaterInMonth = true;
        } else if (gm.id === "irrigation") {
          monthIrrDiff = bm.consumption;
          hasIrrInMonth = true;
        }
        if (!isTenant && !(gm.id === "irrigation" && isIrrAfterCold)) {
          if (bm.has_tariff === false) {
            missingTariff = true;
          } else {
            monthTotalCost += (bm.cost || 0);
          }
        }
      }
    }

    for (const { m, val } of entered) {
      const pv = prev[m.id];
      const tf = tariffs[m.id];
      const mbi = monthBaseInfo[m.id] || {};
      const mBase = mbi.month_base !== undefined ? mbi.month_base : pv;
      const repOffset = mbi.replacement_offset || 0;
      if (mbi.submitted_this_month || mbi.replaced_this_month) {
        hasRepeatOrReplace = true;
      }

      if (pv === null || pv === undefined) {
        missingBase = true;
        deltaParts.push(`${m.plain}: <b>${fmtNum(val)} ${m.unit}</b> (нет начального)`);
        continue;
      }

      const deltaDiff = Math.max(0, val - pv);
      const monthDiff = mBase !== null && mBase !== undefined
        ? Math.max(0, val - mBase) + repOffset
        : deltaDiff;

      deltaParts.push(`${m.plain}: <b>${fmtNum(deltaDiff)} ${m.unit}</b>`);
      monthParts.push(`${m.plain}: <b>${fmtNum(monthDiff)} ${m.unit}</b>`);

      if (m.id === "cold_water") {
        monthColdSum += monthDiff;
        hasColdInMonth = true;
        hasDomWaterInMonth = true;
      } else if (m.id === "hot_water") {
        monthHotSum += monthDiff;
        hasDomWaterInMonth = true;
      }
      if (m.id === "irrigation") {
        monthIrrDiff = monthDiff;
        hasIrrInMonth = true;
        if (isIrrAfterCold) continue;
      }
      if (!isTenant) {
        if (tf === null || tf === undefined) {
          missingTariff = true;
        } else {
          monthTotalCost += roundCostHalfUp(monthDiff, tf);
        }
      }
    }

    const irrExceedsCold = boundGroup === "water" && isIrrAfterCold && hasColdInMonth && hasIrrInMonth && monthIrrDiff > monthColdSum;
    const sewRate = tariffs.sewerage;
    let sewCost = 0;
    if (!isTenant && boundGroup === "water" && hasDomWaterInMonth && sewRate !== null && sewRate !== undefined && sewRate > 0 && !missingBase) {
      const sewVol = isIrrAfterCold && hasIrrInMonth
        ? Math.max(0, monthColdSum - monthIrrDiff) + monthHotSum
        : (monthColdSum + monthHotSum);
      sewCost = roundCostHalfUp(sewVol, sewRate);
      monthTotalCost += sewCost;
      monthParts.push(`Водоотведение: <b>${fmtNum(sewVol)} м³</b>`);
    }

    const lines = [];
    if (hasRepeatOrReplace) {
      lines.push(`С последней подачи — ${deltaParts.join(" · ")}`);
      lines.push(`За текущий месяц — ${monthParts.join(" · ")}`);
    } else {
      lines.push(`Расход за месяц — ${(monthParts.length ? monthParts : deltaParts).join(" · ")}`);
    }

    if (irrExceedsCold) {
      lines.push("⚠️ Расход полива превышает расход ХВС — проверьте показания");
    }

    if (!isTenant) {
      const costLine = missingBase
        ? "⚠️ Для части счётчиков не задано начальное показание"
        : missingTariff
          ? "⚠️ Для части счётчиков не задан тариф"
          : sewCost > 0
            ? `За месяц (по группе): <b>${fmtNum(monthTotalCost)} ₽</b> (вкл. водоотведение ${fmtNum(sewCost)} ₽)`
            : `За месяц (по группе): <b>${fmtNum(monthTotalCost)} ₽</b>`;
      lines.push(costLine);
    }
    box.innerHTML = lines.join("<br>");
  };

  activeGroup.meters.forEach(m => {
    const el = document.getElementById(`in-${m.id}`);
    attachIntMask(el);
    el?.addEventListener("input", updatePreview);
  });

  document.getElementById("btn-submit-group").onclick = () => {
    if (formSubmitting) return;
    if (!activeSubmissionId) activeSubmissionId = genSubmissionId();
    submitMeterGroup(boundAptId, boundGroup, activeGroup.meters, false, activeSubmissionId, false, null, setFormLocked);
  };
  mountAiHelpButton(root, "submit");
}

async function submitMeterGroup(
  aptId,
  groupName,
  groupMeters,
  force,
  submissionId,
  allowDecrease = false,
  frozenMeters = null,
  setFormLocked = null,
) {
  if (aptId !== state.selectedAptId) {
    return showToast("Выбран другой объект. Обновите форму.", "error");
  }
  const meterValues = {};
  if (frozenMeters) {
    Object.assign(meterValues, frozenMeters);
  } else {
    for (const m of groupMeters) {
      const el = document.getElementById(`in-${m.id}`);
      const parsed = parseIntSpaces(el?.value);
      if (parsed.empty) continue;
      if (!parsed.ok) {
        return showToast(`Некорректное значение для ${m.plain}: ${parsed.error}`, "error");
      }
      meterValues[m.id] = parsed.value;
    }
  }
  if (!Object.keys(meterValues).length) return showToast("Введите хотя бы одно показание счётчика", "error");

  const payload = {
    ...meterValues,
    force,
    allow_decrease: Boolean(allowDecrease),
    submission_id: submissionId || genSubmissionId(),
  };

  const btn = document.getElementById("btn-submit-group");
  if (setFormLocked) setFormLocked(true);
  else if (btn) btn.disabled = true;

  try {
    const res = await api(`/api/apartments/${aptId}/readings/${groupName}`, { method: "POST", body: payload });

    if (res.rejected_decrease) {
      if (setFormLocked) setFormLocked(false);
      else if (btn) btn.disabled = false;
      const warningHtml = String(res.warning || "")
        .split("\n")
        .filter(Boolean)
        .map(line => `<p>${esc(line)}</p>`)
        .join("");
      const linkHtml = res.can_open_meters
        ? `<div class="mt-8 center"><button type="button" class="inline-link-btn" id="jump-to-meters-btn">🔧 Перейти к управлению счётчиками</button></div>`
        : "";
      const buttons = res.can_force_decrease
        ? [
            {
              label: "Сохранить",
              onClick: () => {
                submitMeterGroup(aptId, groupName, groupMeters, true, payload.submission_id, true, meterValues, setFormLocked);
              },
            },
            { label: "Отмена", cls: "btn-secondary" },
          ]
        : [
            { label: "Понятно", cls: "btn-secondary" },
          ];
      openModal("⚠️ Значение меньше зафиксированного", `${warningHtml}${linkHtml}`, buttons);
      document.getElementById("jump-to-meters-btn")?.addEventListener("click", async () => {
        closeModal(true);
        state.activeTab = "apartments";
        state.manageSubtab = "settings";
        await renderTab();
        openMetersModal(aptId);
      });
      return;
    }

    if (res.needs_confirm) {
      if (setFormLocked) setFormLocked(false);
      else if (btn) btn.disabled = false;
      return openModal("⚠️ Повторная подача за этот месяц", `<p>${esc(res.warning)}</p>`, [
        {
          label: "Сохранить",
          onClick: () => {
            submitMeterGroup(aptId, groupName, groupMeters, true, payload.submission_id, false, meterValues, setFormLocked);
          },
        },
        { label: "Отмена", cls: "btn-secondary" },
      ]);
    }

    const isTenant = state.user.role === "tenant";
    const sewAdd = res.billing.sewerage_total || 0;
    const irrAdd = res.billing.irrigation_total || 0;
    const waterSum = (res.billing.water_total || 0) + sewAdd + irrAdd;
    const irrVol = res.billing.irrigation_consumption_total || 0;
    const isAfterCold = res.billing.irrigation_mode === "after_cold";
    // P2-07: do not double-count irrigation inside ХВС when irrigation_mode === "after_cold"
    const waterVolSum = isAfterCold
      ? (res.billing.water_consumption_total || 0)
      : ((res.billing.water_consumption_total || 0) + irrVol);
    const tenantWaterMsg = (isAfterCold && irrVol > 0)
      ? `Вода сохранена (за месяц: ${fmtNum(waterVolSum)} м³, в т.ч. полив ${fmtNum(irrVol)} м³)`
      : `Вода сохранена (за месяц: ${fmtNum(waterVolSum)} м³)`;
    const costMap = isTenant
      ? {
          water: tenantWaterMsg,
          electricity: `Показания электроэнергии сохранены (за месяц: ${fmtNum(res.billing.electricity_consumption_total)} кВт·ч)`,
          gas: `Газ сохранён (за месяц: ${fmtNum(res.billing.gas_consumption_total)} м³)`,
        }
      : {
          water: sewAdd > 0
            ? `Вода сохранена (за месяц: ${fmtNum(waterSum)} ₽, вкл. водоотведение ${fmtNum(sewAdd)} ₽)`
            : `Вода сохранена (за месяц: ${fmtNum(waterSum)} ₽)`,
          electricity: `Электричество сохранено (за месяц: ${fmtNum(res.billing.electricity_total)} ₽)`,
          gas: `Газ сохранён (за месяц: ${fmtNum(res.billing.gas_total)} ₽)`,
        };
    showToast(`✅ ${costMap[groupName] || "Показания сохранены"}`);
    if (state.selectedAptId === aptId) {
      await loadApartmentDetail(aptId);
    }
    // P2-15: only navigate to dashboard if user did not switch away while request was in-flight
    if (state.selectedAptId === aptId && state.activeTab === "submit") {
      state.activeTab = "dashboard";
      await renderTab();
    }
  } catch (err) {
    showToast("❌ " + err.message, "error");
    if (setFormLocked) setFormLocked(false);
    else if (btn) btn.disabled = false;
  }
}

// ── History (История) ─────────────────────────────────────────────────
async function renderHistory(root, renderSeq = state.tabRenderSeq) {
  if (!state.selectedAptId) {
    root.innerHTML = `<div class="card center muted">Нет доступных объектов недвижимости.</div>`;
    mountAiHelpButton(root, "history");
    return;
  }
  const aptId = state.selectedAptId;
  const seq = ++state.histReqSeq;
  const q = state.historyMonth ? `?year=${state.historyMonth.split("-")[0]}&month=${state.historyMonth.split("-")[1]}` : "";
  const data = await api(`/api/apartments/${aptId}/history${q}`);
  if (seq !== state.histReqSeq || renderSeq !== state.tabRenderSeq || aptId !== state.selectedAptId || state.activeTab !== "history") return;

  const currentApt = state.apartments.find(a => a.id === aptId) || state.aptDetail?.apartment;
  const canEdit = state.user.role !== "tenant";
  const monthOptions = `<option value="">Все последние</option>` +
    data.months.map(m => {
      const key = `${m.year}-${m.month}`;
      return `<option value="${key}" ${state.historyMonth === key ? "selected" : ""}>${MONTH_RU[m.month]} ${m.year}</option>`;
    }).join("");

  const isTenantHist = state.user.role === "tenant";
  const listHtml = data.readings.length
    ? data.readings.map(r => {
        const metaLine = (!isTenantHist && r.submitted_by !== undefined && r.submitted_by !== null)
          ? `#${r.id} · ${esc(r.reading_date)} · ID ${r.submitted_by}`
          : `#${r.id} · ${esc(r.reading_date)}`;
        return `
        <div class="table-row">
          <div>
            <div class="bold">${esc(r.meter_type === "t" ? "⚡ Электричество" : r.label)}: ${fmtNum(r.value)} ${esc(r.unit)}${r.is_replacement_init ? ' <span class="pill">новый счётчик</span>' : ""}</div>
            <div class="small muted">${metaLine}</div>
          </div>
          ${canEdit && !r.is_replacement_init ? `<button class="btn btn-secondary btn-sm edit-reading-btn" data-id="${r.id}" data-val="${r.value}" data-lbl="${esc(r.label)}">✏️</button>` : ""}
        </div>`;
      }).join("")
    : `<p class="muted center">Показаний за выбранный период нет.</p>`;
  const billParts = [];
  if (isTenantHist) {
    if (Object.keys(data.billing.meters).some(k => k === "cold_water" || k === "hot_water")) {
      billParts.push(`вода <b>${fmtNum(data.billing.water_consumption_total)} м³</b> (${fmtNum(data.billing.water_total || 0)} ₽)`);
    }
    if (data.billing.sewerage) {
      billParts.push(`водоотведение <b>${fmtNum(data.billing.sewerage_consumption_total || 0)} м³</b> (${fmtNum(data.billing.sewerage_total || 0)} ₽)`);
    }
    if (Object.keys(data.billing.meters).includes("irrigation")) {
      const irrCostPart = data.billing.irrigation_mode !== "after_cold" ? ` (${fmtNum(data.billing.irrigation_total || 0)} ₽)` : "";
      billParts.push(`полив <b>${fmtNum(data.billing.irrigation_consumption_total || 0)} м³</b>${irrCostPart}`);
    }
    if (Object.keys(data.billing.meters).some(k => ["t", "t1", "t2", "t3"].includes(k))) {
      billParts.push(`электричество <b>${fmtNum(data.billing.electricity_consumption_total)} кВт·ч</b> (${fmtNum(data.billing.electricity_total || 0)} ₽)`);
    }
    if (Object.keys(data.billing.meters).includes("gas")) {
      billParts.push(`газ <b>${fmtNum(data.billing.gas_consumption_total)} м³</b> (${fmtNum(data.billing.gas_total || 0)} ₽)`);
    }
    if (data.billing.grand_total !== undefined) {
      billParts.push(`всего <b>${fmtNum(data.billing.grand_total)} ₽</b>`);
    }
  } else {
    if (data.billing.water_total || Object.keys(data.billing.meters).some(k => k === "cold_water" || k === "hot_water")) {
      billParts.push(`вода <b>${fmtNum(data.billing.water_total)} ₽</b>`);
    }
    if (data.billing.sewerage) {
      billParts.push(`водоотведение <b>${fmtNum(data.billing.sewerage_total)} ₽</b>`);
    }
    if (data.billing.irrigation_mode !== "after_cold" && (data.billing.irrigation_total || Object.keys(data.billing.meters).includes("irrigation"))) {
      billParts.push(`полив <b>${fmtNum(data.billing.irrigation_total || 0)} ₽</b>`);
    }
    if (data.billing.electricity_total || Object.keys(data.billing.meters).some(k => ["t", "t1", "t2", "t3"].includes(k))) {
      billParts.push(`электричество <b>${fmtNum(data.billing.electricity_total)} ₽</b>`);
    }
    if (data.billing.gas_total || Object.keys(data.billing.meters).includes("gas")) {
      billParts.push(`газ <b>${fmtNum(data.billing.gas_total)} ₽</b>`);
    }
    billParts.push(`всего <b>${fmtNum(data.billing.grand_total)} ₽</b>`);
  }

  const histIncompleteBanner = (state.historyMonth && data.billing && data.billing.is_complete === false && data.billing.incomplete_reasons?.length)
    ? `<div class="incomplete-banner">⚠️ Предварительный расчёт: ${esc(data.billing.incomplete_reasons.join(", "))}</div>`
    : "";

  root.innerHTML = `
    <div class="card">
      <div class="row-between">
        <h2>📜 История — ${esc(propShort(currentApt))}</h2>
        <select id="month-filter" class="apt-select">${monthOptions}</select>
      </div>
      ${state.historyMonth ? `<div class="preview-box mt-8">За ${esc(data.billing.period_label)}${data.billing?.is_complete === false ? " (предв.)" : ""}: ${billParts.join(" · ")}</div>` : ""}
      ${histIncompleteBanner}
      <div class="mt-8">${listHtml}</div>
    </div>
  `;

  document.getElementById("month-filter").onchange = async (e) => {
    state.historyMonth = e.target.value;
    showLoading(root, "Загружаю историю...");
    try {
      await renderHistory(root, renderSeq);
    } catch (err) {
      showToast("❌ " + (err.message || "Не удалось загрузить историю"), "error");
      root.innerHTML = `
        <div class="card center">
          <p class="muted">⚠️ ${esc(err.message || "Ошибка загрузки истории")}</p>
          <button class="btn mt-12" id="btn-retry-history">🔄 Повторить</button>
        </div>`;
      document.getElementById("btn-retry-history")?.addEventListener("click", () => {
        showLoading(root, "Загружаю историю...");
        renderHistory(root, state.tabRenderSeq).catch(e2 => showToast("❌ " + e2.message, "error"));
      });
    }
  };

  root.querySelectorAll(".edit-reading-btn").forEach(btn => {
    btn.onclick = () => {
      const id = Number(btn.dataset.id);
      const initialDigits = parseIntSpaces(btn.dataset.val).digits;
      openModal(`Корректировка #${id}`, `
        <p class="small muted">${esc(btn.dataset.lbl)}</p>
        <div class="field"><label>Новое целое значение</label><input type="text" inputmode="numeric" autocomplete="off" class="int-mask" id="corr-val" value="${esc(formatIntSpaces(btn.dataset.val))}" /></div>
      `, [
        {
          id: "modal-save-corr",
          label: "Сохранить",
          disabled: true,
          onClick: async () => {
            const parsed = parseIntSpaces(document.getElementById("corr-val").value);
            if (parsed.empty || !parsed.ok) { showToast(parsed.error || "Введите целое число >= 0", "error"); return false; }
            try {
              await api(`/api/readings/${id}`, { method: "PUT", body: { value: parsed.value } });
              showToast("✅ Показание исправлено");
              await loadApartmentDetail(state.selectedAptId);
              await renderHistory(root, state.tabRenderSeq);
            } catch (err) { showToast("❌ " + err.message, "error"); return false; }
          },
        },
        { label: "Отмена", cls: "btn-secondary" },
      ]);

      const corrInput = document.getElementById("corr-val");
      const saveBtn = document.getElementById("modal-save-corr");
      corrInput?.addEventListener("input", () => {
        const parsed = parseIntSpaces(corrInput.value);
        if (saveBtn) saveBtn.disabled = parsed.empty || !parsed.ok || parsed.digits === initialDigits;
      });
    };
  });
  mountAiHelpButton(root, "history");
}

// ── Photo (Фото — без сохранения на сервере, LOW-09 isUploading) ──────
function getPhotoResourceOptions(apt) {
  const enabled = new Set(getEnabledMeters(apt));
  const opts = [];
  if (enabled.has("cold_water")) opts.push({ id: "cold_water", icon: "💧", label: "ХВС" });
  if (enabled.has("hot_water")) opts.push({ id: "hot_water", icon: "♨️", label: "ГВС" });
  if (enabled.has("irrigation")) opts.push({ id: "irrigation", icon: "🌱", label: "Полив" });
  if (enabled.has("t") || enabled.has("t1") || enabled.has("t2") || enabled.has("t3")) {
    opts.push({ id: "electricity", icon: "⚡", label: "Электричество" });
  }
  if (enabled.has("gas")) opts.push({ id: "gas", icon: "🔥", label: "Газ" });
  return opts;
}

function renderPhoto(root) {
  if (!state.aptDetail) {
    root.innerHTML = `<div class="card center muted">Нет доступных объектов недвижимости.</div>`;
    mountAiHelpButton(root, "photo");
    return;
  }
  const apt = state.aptDetail.apartment;
  const boundAptId = apt.id;
  const isTenant = state.user.role === "tenant";
  const resources = getPhotoResourceOptions(apt);
  const selectedIds = new Set();
  let isUploading = false;

  const recipientHint = isTenant
    ? "Фото будет переслано наймодателю в Telegram."
    : "Фото будет переслано владельцам объекта в Telegram.";
  const sendBtnLabel = isTenant ? "📤 Отправить фото наймодателю" : "📤 Отправить владельцам";

  root.innerHTML = `
    <div class="card">
      <h2>📷 Фото счётчиков — ${esc(propShort(apt))}</h2>
      <p class="small muted">${recipientHint}</p>
      <div class="field mt-8"><label>Выберите или сделайте фото (JPEG, PNG, WebP, GIF до 10 МБ)</label><input type="file" id="photo-file" accept="image/jpeg,image/png,image/webp,image/gif" /></div>
      ${resources.length ? `
        <div class="field" id="photo-resources-field">
          <label>Что на фото? (нажмите, чтобы добавить в описание)</label>
          <div class="resource-chips" id="photo-resource-chips">
            ${resources.map(r => `<button type="button" class="resource-chip" data-res-id="${r.id}">${r.icon} ${esc(r.label)}</button>`).join("")}
          </div>
        </div>` : ""}
      <div class="field"><label>Дополнительный комментарий (необязательно)</label><input type="text" id="photo-comment" placeholder="Например: за ноябрь" /></div>
      <div id="photo-caption-preview" class="photo-caption-preview hidden"></div>
      <button class="btn" id="btn-send-photo" disabled>${sendBtnLabel}</button>
    </div>
  `;

  const fileInput = document.getElementById("photo-file");
  const commentInput = document.getElementById("photo-comment");
  const previewBox = document.getElementById("photo-caption-preview");
  const sendBtn = document.getElementById("btn-send-photo");

  const buildPhotoComment = () => {
    const chosenLabels = resources.filter(r => selectedIds.has(r.id)).map(r => r.label);
    const extra = (commentInput?.value || "").trim();
    if (chosenLabels.length && extra) return `${chosenLabels.join(", ")} — ${extra}`;
    if (chosenLabels.length) return chosenLabels.join(", ");
    return extra;
  };

  const updatePhotoUi = () => {
    const caption = buildPhotoComment();
    if (previewBox) {
      if (caption) {
        previewBox.innerHTML = `💬 Описание под фото: <b>${esc(caption)}</b>`;
        previewBox.classList.remove("hidden");
      } else {
        previewBox.classList.add("hidden");
      }
    }
    if (sendBtn) {
      sendBtn.disabled = isUploading || !(fileInput?.files?.length > 0);
      sendBtn.textContent = isUploading ? "⏳ Отправляю фото..." : sendBtnLabel;
    }
  };

  fileInput?.addEventListener("change", updatePhotoUi);
  commentInput?.addEventListener("input", updatePhotoUi);

  root.querySelectorAll(".resource-chip").forEach(btn => {
    btn.addEventListener("click", () => {
      if (isUploading) return;
      haptic("light");
      const id = btn.dataset.resId;
      if (selectedIds.has(id)) {
        selectedIds.delete(id);
        btn.classList.remove("active");
      } else {
        selectedIds.add(id);
        btn.classList.add("active");
      }
      updatePhotoUi();
    });
  });

  sendBtn.onclick = async () => {
    if (isUploading) return;
    if (!fileInput?.files?.length) return showToast("Выберите фотографию", "error");
    const fd = new FormData();
    fd.append("file", fileInput.files[0]);
    fd.append("comment", buildPhotoComment());
    isUploading = true;
    updatePhotoUi();
    try {
      const res = await api(`/api/apartments/${boundAptId}/photo`, { method: "POST", body: fd });
      const sentCnt = res.sent !== undefined ? res.sent : (res.recipients_count || 0);
      const attemptedCnt = res.attempted !== undefined ? res.attempted : sentCnt;
      const failedCnt = res.failed || 0;
      if (sentCnt > 0) {
        if (failedCnt > 0) {
          showToast(`⚠️ Фото доставлено частично (${sentCnt} из ${attemptedCnt})`);
        } else {
          showToast(`✅ Фото отправлено (получателей: ${sentCnt})`);
        }
        fileInput.value = "";
        if (commentInput) commentInput.value = "";
        selectedIds.clear();
        root.querySelectorAll(".resource-chip.active").forEach(b => b.classList.remove("active"));
      } else if (attemptedCnt === 0) {
        showToast("⚠️ Получателей в Telegram не найдено — фото не доставлено", "error");
      } else {
        showToast("❌ Не удалось доставить фото в Telegram — попробуйте ещё раз", "error");
      }
    } catch (err) {
      showToast("❌ " + err.message, "error");
    } finally {
      isUploading = false;
      updatePhotoUi();
    }
  };
  mountAiHelpButton(root, "photo");
}

// ── Settings & Meters Management Modals ───────────────────────────────
async function openMetersModal(aptId) {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId) return;
  const enabled = getEnabledMeters(apt);
  const physicalDevices = getPhysicalMeterDevices(enabled);
  if (!physicalDevices.length) {
    return showToast("Для объекта не подключено ни одного счётчика", "error");
  }

  let devices = state.aptDetail?.meter_devices || [];
  try {
    const resp = await api(`/api/apartments/${aptId}/meters`);
    devices = resp.devices || [];
  } catch (err) {
    showToast("❌ " + err.message, "error");
    return;
  }

  const devMap = new Map(devices.map(d => [d.meter_type, d]));
  const selectedIntervals = {};
  physicalDevices.forEach(mt => {
    const d = devMap.get(mt);
    selectedIntervals[mt] = new Set(Array.isArray(d?.notify_intervals) ? d.notify_intervals : []);
  });

  const cardsHtml = physicalDevices.map(mt => {
    const label = METER_DEVICE_LABELS[mt] || mt;
    const dev = devMap.get(mt) || {};
    const activeSet = selectedIntervals[mt];
    return `
      <div class="meter-device-card" data-dev-mt="${mt}">
        <h4>${esc(label)}</h4>
        <div class="field">
          <label>Номер счётчика (необязательно)</label>
          <input type="text" id="md-ser-${mt}" maxlength="100" placeholder="Например: 12345678" value="${esc(dev.serial_number || "")}" />
        </div>
        <div class="field">
          <label>Срок поверки (ДД.ММ.ГГГГ)</label>
          ${dateFieldHtml(`md-due-${mt}`, `md-due-nat-${mt}`, dev.verification_due_date || "", `Срок поверки ${label}`)}
        </div>
        <div class="field" style="margin-bottom:0">
          <label>Уведомить о поверке или замене счётчика</label>
          <div class="notify-chips">
            ${VERIFY_INTERVALS.map(iv => `
              <button type="button" class="notify-chip ${activeSet.has(iv.id) ? "active" : ""}" data-md-mt="${mt}" data-md-iv="${iv.id}">
                ${esc(iv.label)}
              </button>
            `).join("")}
          </div>
        </div>
      </div>`;
  }).join("");

  const bodyHtml = `
    <div style="margin-bottom:12px">
      <button type="button" class="btn btn-secondary" id="btn-open-replace-meter">🔄 Замена счётчика</button>
    </div>
    <p class="small muted">Уведомления о поверке приходят владельцу объекта в ${esc(getActiveNotificationSchedule().fullStr)}.</p>
    <div class="mt-8">${cardsHtml}</div>
  `;

  const readMetersSnap = () => JSON.stringify(
    physicalDevices.map(mt => ({
      mt,
      serial: (document.getElementById(`md-ser-${mt}`)?.value || "").trim(),
      due: (document.getElementById(`md-due-${mt}`)?.value || "").trim(),
      intervals: VERIFY_INTERVALS.map(v => v.id).filter(iv => selectedIntervals[mt].has(iv)),
    }))
  );

  openModal(`🔧 Управление счётчиками — ${propShort(apt)}`, bodyHtml, [
    {
      id: "modal-save-meters",
      label: "💾 Сохранить",
      disabled: true,
      onClick: async () => {
        const items = [];
        for (const mt of physicalDevices) {
          const label = METER_DEVICE_LABELS[mt] || mt;
          const serial = (document.getElementById(`md-ser-${mt}`)?.value || "").trim() || null;
          const dueRaw = document.getElementById(`md-due-${mt}`)?.value || "";
          const parsedDue = parseDisplayDate(dueRaw);
          if (!parsedDue.ok) {
            showToast(`❌ ${label}: ${parsedDue.error}`, "error");
            return false;
          }
          items.push({
            meter_type: mt,
            serial_number: serial,
            verification_due_date: parsedDue.display,
            notify_intervals: VERIFY_INTERVALS.map(v => v.id).filter(iv => selectedIntervals[mt].has(iv)),
          });
        }
        try {
          await api(`/api/apartments/${aptId}/meters`, { method: "PUT", body: { items } });
          showToast("✅ Данные счётчиков сохранены");
          await loadApartmentDetail(aptId);
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    { label: "Отмена", cls: "btn-secondary" },
  ]);

  physicalDevices.forEach(mt => attachDateField(`md-due-${mt}`, `md-due-nat-${mt}`));

  const initialMetersSnap = readMetersSnap();
  const saveMetersBtn = document.getElementById("modal-save-meters");
  const updateMetersDirty = () => {
    if (saveMetersBtn) saveMetersBtn.disabled = readMetersSnap() === initialMetersSnap;
  };

  physicalDevices.forEach(mt => {
    document.getElementById(`md-ser-${mt}`)?.addEventListener("input", updateMetersDirty);
    document.getElementById(`md-due-${mt}`)?.addEventListener("input", updateMetersDirty);
    document.getElementById(`md-due-${mt}`)?.addEventListener("change", updateMetersDirty);
  });

  document.querySelectorAll(".notify-chip").forEach(btn => {
    btn.addEventListener("click", () => {
      haptic("light");
      const mt = btn.dataset.mdMt;
      const iv = btn.dataset.mdIv;
      if (selectedIntervals[mt].has(iv)) {
        selectedIntervals[mt].delete(iv);
        btn.classList.remove("active");
      } else {
        selectedIntervals[mt].add(iv);
        btn.classList.add("active");
      }
      updateMetersDirty();
    });
  });

  document.getElementById("btn-open-replace-meter")?.addEventListener("click", () => {
    closeModal(true);
    openReplaceMeterModal(aptId);
  });
}

function openReplaceMeterModal(aptId) {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId) return;
  const enabled = getEnabledMeters(apt);
  const physicalDevices = getPhysicalMeterDevices(enabled);
  const multiElecEnabled = MULTI_ELEC_IDS.filter(id => enabled.includes(id));
  const prev = state.aptDetail?.prev_readings || {};

  const optionsHtml = physicalDevices.map(mt => {
    const label = METER_DEVICE_LABELS[mt] || mt;
    return `<option value="${mt}">${esc(label)}</option>`;
  }).join("");

  const renderValueFields = (selectedDevice) => {
    const isMultiElec = selectedDevice === "t" && multiElecEnabled.length > 0;
    if (isMultiElec) {
      return multiElecEnabled.map(mt => {
        const meta = METER_META.find(m => m.id === mt) || { plain: mt, unit: "кВт·ч" };
        const pv = prev[mt];
        const pvTxt = pv === null || pv === undefined ? "не задано" : `${fmtNum(pv)} ${meta.unit}`;
        return `
          <div class="meter-device-card">
            <h4>${esc(meta.label)} <span class="small muted">(последнее: ${esc(pvTxt)})</span></h4>
            <div class="grid-2">
              <div class="field" style="margin-bottom:0">
                <label>Старый (финал)</label>
                <input type="text" inputmode="numeric" autocomplete="off" class="int-mask" id="rep-old-${mt}" placeholder="Финал" />
              </div>
              <div class="field" style="margin-bottom:0">
                <label>Новый (старт)</label>
                <input type="text" inputmode="numeric" autocomplete="off" class="int-mask" id="rep-new-${mt}" value="0" placeholder="0" />
              </div>
            </div>
          </div>`;
      }).join("");
    }
    const meta = METER_META.find(m => m.id === selectedDevice) || { unit: "" };
    const pv = prev[selectedDevice];
    const pvTxt = pv === null || pv === undefined
      ? "Последнее показание не задано"
      : `Последнее зафиксированное показание: ${fmtNum(pv)} ${meta.unit}`;
    return `
      <div class="small muted" style="margin-bottom:8px">${esc(pvTxt)}</div>
      <div class="field">
        <label>Конечное показание старого счётчика</label>
        <input type="text" inputmode="numeric" autocomplete="off" class="int-mask" id="rep-old-final" placeholder="Например: 12 480" />
      </div>
      <div class="field">
        <label>Начальное показание нового счётчика</label>
        <input type="text" inputmode="numeric" autocomplete="off" class="int-mask" id="rep-new-init" value="0" placeholder="Например: 0" />
      </div>`;
  };

  const firstDev = physicalDevices[0];
  let activeReplacementId = null;
  openModal(`🔄 Замена счётчика — ${propShort(apt)}`, `
    <p class="small muted">Остаток потребления по старому счётчику будет учтён в текущем месяце, а дальнейший расчёт пойдёт с начального показания нового счётчика.</p>
    <div class="field mt-8">
      <label>Выберите счётчик для замены</label>
      <select id="rep-meter-type">${optionsHtml}</select>
    </div>
    <div id="rep-values-wrap">${renderValueFields(firstDev)}</div>
    <div class="field">
      <label>Номер нового счётчика (необязательно)</label>
      <input type="text" id="rep-new-serial" maxlength="100" placeholder="Например: 87654321" />
    </div>
    <div class="field">
      <label>Новый срок поверки (необязательно, ДД.ММ.ГГГГ)</label>
      ${dateFieldHtml("rep-new-due", "rep-new-due-nat", "", "Срок поверки нового счётчика")}
    </div>
  `, [
    {
      id: "modal-replace-meter",
      label: "✅ Выполнить замену",
      disabled: true,
      onClick: async () => {
        const devMt = document.getElementById("rep-meter-type").value;
        const dueParsed = parseDisplayDate(document.getElementById("rep-new-due").value);
        if (!dueParsed.ok) {
          showToast(dueParsed.error, "error");
          return false;
        }
        const newSerial = (document.getElementById("rep-new-serial").value || "").trim() || null;
        const isMultiElec = devMt === "t" && multiElecEnabled.length > 0;
        if (!activeReplacementId) activeReplacementId = genSubmissionId();

        let body;
        if (isMultiElec) {
          const entries = [];
          for (const mt of multiElecEnabled) {
            const meta = METER_META.find(m => m.id === mt) || { plain: mt };
            const oldP = parseIntSpaces(document.getElementById(`rep-old-${mt}`)?.value);
            if (oldP.empty || !oldP.ok) {
              showToast(`${meta.plain}: ${oldP.error || "укажите конечное показание старого счётчика"}`, "error");
              return false;
            }
            const newP = parseIntSpaces(document.getElementById(`rep-new-${mt}`)?.value);
            if (newP.empty || !newP.ok) {
              showToast(`${meta.plain}: ${newP.error || "укажите начальное показание нового счётчика"}`, "error");
              return false;
            }
            entries.push({ meter_type: mt, old_final_value: oldP.value, new_initial_value: newP.value });
          }
          body = {
            meter_type: "t",
            tariff_entries: entries,
            new_serial_number: newSerial,
            new_verification_due_date: dueParsed.display,
            replacement_id: activeReplacementId,
          };
        } else {
          const oldParsed = parseIntSpaces(document.getElementById("rep-old-final")?.value);
          if (oldParsed.empty || !oldParsed.ok) {
            showToast(oldParsed.error || "Укажите конечное показание старого счётчика", "error");
            return false;
          }
          const newParsed = parseIntSpaces(document.getElementById("rep-new-init")?.value);
          if (newParsed.empty || !newParsed.ok) {
            showToast(newParsed.error || "Укажите начальное показание нового счётчика", "error");
            return false;
          }
          body = {
            meter_type: devMt,
            old_final_value: oldParsed.value,
            new_initial_value: newParsed.value,
            new_serial_number: newSerial,
            new_verification_due_date: dueParsed.display,
            replacement_id: activeReplacementId,
          };
        }

        try {
          await api(`/api/apartments/${aptId}/meters/replace`, { method: "POST", body });
          showToast("✅ Замена счётчика зафиксирована");
          await loadApartmentDetail(aptId);
          await renderTab();
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    { label: "Отмена", cls: "btn-secondary" },
  ]);

  attachDateField("rep-new-due", "rep-new-due-nat");
  const replaceBtn = document.getElementById("modal-replace-meter");
  const updateReplaceReady = () => {
    activeReplacementId = null;
    if (!replaceBtn) return;
    const devMt = document.getElementById("rep-meter-type")?.value;
    const isMultiElec = devMt === "t" && multiElecEnabled.length > 0;
    let ready = true;
    if (isMultiElec) {
      for (const mt of multiElecEnabled) {
        const oldP = parseIntSpaces(document.getElementById(`rep-old-${mt}`)?.value);
        const newP = parseIntSpaces(document.getElementById(`rep-new-${mt}`)?.value);
        if (oldP.empty || !oldP.ok || newP.empty || !newP.ok) {
          ready = false;
          break;
        }
      }
    } else {
      const oldP = parseIntSpaces(document.getElementById("rep-old-final")?.value);
      const newP = parseIntSpaces(document.getElementById("rep-new-init")?.value);
      if (oldP.empty || !oldP.ok || newP.empty || !newP.ok) {
        ready = false;
      }
    }
    replaceBtn.disabled = !ready;
  };
  const wireReplaceInputs = () => {
    document.querySelectorAll("#rep-values-wrap .int-mask").forEach(el => {
      attachIntMask(el);
      el.addEventListener("input", updateReplaceReady);
    });
    updateReplaceReady();
  };
  wireReplaceInputs();
  document.getElementById("rep-meter-type")?.addEventListener("change", (e) => {
    const wrap = document.getElementById("rep-values-wrap");
    if (!wrap) return;
    wrap.innerHTML = renderValueFields(e.target.value);
    wireReplaceInputs();
  });
}

function openNotificationSettingsModal(aptId) {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId) return;
  const ns = state.aptDetail?.notification_settings || {};
  const famId = ns.family_id || apt.family_id;
  if (!famId) {
    showToast("Семья для объекта не определена", "error");
    return;
  }

  const initTz = Number.isInteger(ns.timezone_offset) ? ns.timezone_offset : 5;
  const initHour = Number.isInteger(ns.notification_hour) ? ns.notification_hour : 15;
  const initMin = Number.isInteger(ns.notification_minute) ? ns.notification_minute : 0;
  const initTimeStr = `${String(initHour).padStart(2, "0")}:${String(initMin).padStart(2, "0")}`;

  const timeOptions = [];
  for (let h = 0; h < 24; h++) {
    for (const m of [0, 30]) {
      const val = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
      timeOptions.push(val);
    }
  }
  if (!timeOptions.includes(initTimeStr)) {
    timeOptions.push(initTimeStr);
    timeOptions.sort();
  }

  const tzOptionsHtml = TIMEZONE_OPTIONS.map(t =>
    `<option value="${t.offset}" ${t.offset === initTz ? "selected" : ""}>${esc(t.label)}</option>`
  ).join("");
  const timeOptionsHtml = timeOptions.map(tm =>
    `<option value="${tm}" ${tm === initTimeStr ? "selected" : ""}>${tm}</option>`
  ).join("");

  const bodyHtml = `
    <p class="small muted">Выберите часовой пояс и время, в которое будут приходить ежедневные напоминания для вашей семьи (подача показаний, поверка счётчиков, сроки договоров и оплата найма).</p>
    <div class="field mt-8">
      <label for="notif-tz">🌍 Часовой пояс</label>
      <select id="notif-tz" class="wheel-select">${tzOptionsHtml}</select>
    </div>
    <div class="field" style="margin-bottom:0">
      <label for="notif-time">⏰ Время уведомлений</label>
      <select id="notif-time" class="wheel-select">${timeOptionsHtml}</select>
    </div>
  `;

  const readSnap = () => JSON.stringify({
    tz: String(document.getElementById("notif-tz")?.value ?? ""),
    tm: String(document.getElementById("notif-time")?.value ?? ""),
  });

  openModal("🔔 Настройка уведомлений", bodyHtml, [
    {
      id: "modal-save-notifications",
      label: "💾 Сохранить",
      disabled: true,
      onClick: async () => {
        const tzVal = Number(document.getElementById("notif-tz")?.value);
        const tmVal = String(document.getElementById("notif-time")?.value || "15:00");
        const [hh, mm] = tmVal.split(":").map(Number);
        try {
          const res = await api(`/api/families/${famId}/notifications`, {
            method: "PUT",
            body: {
              timezone_offset: tzVal,
              notification_hour: hh,
              notification_minute: mm,
            },
          });
          if (res.notification_settings) {
            state.aptDetail.notification_settings = res.notification_settings;
            state.appInfo.timezone_offset = res.notification_settings.timezone_offset;
            state.appInfo.notification_hour = res.notification_settings.notification_hour;
            state.appInfo.notification_minute = res.notification_settings.notification_minute;
          }
          showToast("✅ Настройки уведомлений сохранены");
          await loadApartmentDetail(aptId);
          await renderTab();
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    { label: "Отмена", cls: "btn-secondary" },
  ]);

  const initialSnap = readSnap();
  const saveBtn = document.getElementById("modal-save-notifications");
  const updateDirty = () => {
    if (saveBtn) saveBtn.disabled = readSnap() === initialSnap;
  };
  document.getElementById("notif-tz")?.addEventListener("change", updateDirty);
  document.getElementById("notif-time")?.addEventListener("change", updateDirty);
}

function openPropertySettingsModal(aptId) {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId) return;
  const enabled = getEnabledMeters(apt);
  let editPropType = apt.property_type || "apartment";
  const curMeta = getPropertyMeta(editPropType);

  const bodyHtml = `
    <div class="field">
      <label>Тип недвижимости</label>
      <div class="type-picker" id="edit-type-picker">
        ${PROPERTY_TYPES.map(t => `
          <button type="button" class="type-btn ${t.id === editPropType ? "active" : ""}" data-edit-ptype="${t.id}">
            ${t.icon} ${t.label}
          </button>
        `).join("")}
      </div>
    </div>
    <div class="field" style="margin-bottom:0">
      <label id="edit-prop-num-label">${curMeta.numLabel}</label>
      <input type="text" id="s-number" maxlength="50" value="${esc(apt.number)}" placeholder="${curMeta.placeholder}" />
    </div>
  `;

  const initBasicSnap = JSON.stringify({
    number: String(apt.number || "").trim(),
    property_type: editPropType,
  });

  openModal(`🏠 Настройки объекта недвижимости`, bodyHtml, [
    {
      id: "modal-save-property-basic",
      label: "💾 Сохранить",
      disabled: true,
      onClick: async () => {
        const number = (document.getElementById("s-number")?.value || "").trim();
        if (!number) {
          showToast("Укажите номер или название объекта", "error");
          return false;
        }
        const body = { number, property_type: editPropType };
        if (editPropType !== "house" && enabled.includes("irrigation")) {
          const filtered = enabled.filter(m => m !== "irrigation");
          body.enabled_meters = filtered.length ? filtered : ["cold_water"];
          body.irrigation_mode = "parallel";
        }
        try {
          await api(`/api/apartments/${aptId}/settings`, { method: "PUT", body });
          showToast("✅ Настройки объекта сохранены");
          const me = await api("/api/me");
          state.apartments = me.apartments;
          renderAptSelector();
          await loadApartmentDetail(aptId);
          await renderTab();
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    { label: "Отмена", cls: "btn-secondary" },
  ]);

  const saveBtn = document.getElementById("modal-save-property-basic");
  const updateBasicDirty = () => {
    if (!saveBtn) return;
    const curNum = (document.getElementById("s-number")?.value || "").trim();
    const curSnap = JSON.stringify({ number: curNum, property_type: editPropType });
    saveBtn.disabled = !curNum || curSnap === initBasicSnap;
  };

  document.getElementById("s-number")?.addEventListener("input", updateBasicDirty);

  document.querySelectorAll("#edit-type-picker .type-btn").forEach(btn => {
    btn.onclick = () => {
      haptic("light");
      editPropType = btn.dataset.editPtype;
      document.querySelectorAll("#edit-type-picker .type-btn").forEach(b => b.classList.toggle("active", b === btn));
      const meta = getPropertyMeta(editPropType);
      document.getElementById("edit-prop-num-label").textContent = meta.numLabel;
      document.getElementById("s-number").placeholder = meta.placeholder;
      updateBasicDirty();
    };
  });
}

function openEnabledMetersModal(aptId, activePropertyType) {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId) return;
  const ptype = activePropertyType || apt.property_type || "apartment";
  const pmeta = getPropertyMeta(ptype);
  const enabled = getEnabledMeters(apt);
  const initialIrrMode = apt.irrigation_mode || "parallel";

  const getSnap = () => JSON.stringify({
    meters: sel.getEnabledMeters(),
    irr: sel.getEnabledMeters().includes("irrigation") ? sel.getIrrigationMode() : "parallel",
  });

  let initialSnap = "";
  const doSave = async () => {
    const enabledMeters = sel.getEnabledMeters();
    if (!enabledMeters.length) {
      showToast("Выберите хотя бы один счётчик", "error");
      return false;
    }
    const irrMode = sel.getIrrigationMode();
    try {
      await api(`/api/apartments/${aptId}/settings`, {
        method: "PUT",
        body: {
          property_type: ptype,
          enabled_meters: enabledMeters,
          irrigation_mode: irrMode,
        },
      });
      showToast("✅ Состав счётчиков сохранён");
      const me = await api("/api/me");
      state.apartments = me.apartments;
      renderAptSelector();
      await loadApartmentDetail(aptId);
      await renderTab();
      return true;
    } catch (err) {
      showToast("❌ " + err.message, "error");
      return false;
    }
  };

  openModal(
    `🚰 Счётчики ${pmeta.inLocative} — ${propShort(apt)}`,
    renderMeterSelectorHtml("editm", enabled, ptype, initialIrrMode),
    [
      {
        id: "modal-save-enabled-meters",
        label: "💾 Сохранить",
        disabled: true,
        onClick: async () => {
          const enabledMeters = sel.getEnabledMeters();
          if (!enabledMeters.length) {
            showToast("Выберите хотя бы один счётчик", "error");
            return false;
          }
          const irrMode = sel.getIrrigationMode();
          const irrChanged = enabledMeters.includes("irrigation") && irrMode !== initialIrrMode;
          if (irrChanged && (state.aptDetail?.readings_count || 0) > 0) {
            closeModal(true);
            openModal("⚠️ Изменение схемы полива", `
              <p>По объекту уже есть сохранённые показания. Изменение схемы подключения полива повлияет на расчёт водоотведения за исторические периоды.</p>
              <p class="small muted">Вы уверены, что хотите сохранить изменения?</p>
            `, [
              { label: "💾 Сохранить", onClick: doSave },
              { label: "Отмена", cls: "btn-secondary" },
            ]);
            return false;
          }
          return await doSave();
        },
      },
      { label: "Отмена", cls: "btn-secondary" },
    ]
  );

  const saveBtn = document.getElementById("modal-save-enabled-meters");
  const updateDirty = () => {
    if (!saveBtn || !initialSnap) return;
    const ms = sel.getEnabledMeters();
    saveBtn.disabled = !ms.length || getSnap() === initialSnap;
  };
  const sel = wireMeterSelector("editm", detectElectricityMode(enabled), updateDirty, initialIrrMode);
  initialSnap = getSnap();
  updateDirty();
}

function openSubmissionDaysModal(aptId) {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId) return;
  const checked = new Set(getEnabledMeters(apt));
  const hasWaterAny = checked.has("cold_water") || checked.has("hot_water") || checked.has("irrigation");
  const hasE = checked.has("t") || checked.has("t1") || checked.has("t2") || checked.has("t3");
  const hasG = checked.has("gas");
  const enabledHousing = getEnabledHousingServices(apt);

  if (!hasWaterAny && !hasE && !hasG && !enabledHousing.length) {
    return showToast("Сначала выберите хотя бы один счётчик или услугу для объекта", "error");
  }

  const housingDayFields = enabledHousing.map(svc => {
    const val = apt[`${svc.id}_submission_day`] ?? "";
    return `<div class="field"><label>${esc(svc.label)}</label><input type="number" min="1" max="31" id="m-hday-${svc.id}" placeholder="1–31" value="${val}" /></div>`;
  }).join("");

  const bodyHtml = `
    <p class="small muted">Выберите день отправки показаний счётчиков (с 1 по 31 число) и напоминаний по услугам. Если на один день назначено несколько напоминаний, придёт одно общее сообщение.</p>
    <div class="mt-8">
      ${hasWaterAny ? `<div class="field"><label>💧 Вода</label><input type="number" min="1" max="31" id="m-wday" placeholder="1–31" value="${apt.water_submission_day ?? ""}" /></div>` : ""}
      ${hasE ? `<div class="field"><label>⚡ Электричество</label><input type="number" min="1" max="31" id="m-eday" placeholder="1–31" value="${apt.electricity_submission_day ?? ""}" /></div>` : ""}
      ${hasG ? `<div class="field"><label>🔥 Газ</label><input type="number" min="1" max="31" id="m-gday" placeholder="1–31" value="${apt.gas_submission_day ?? ""}" /></div>` : ""}
      ${housingDayFields}
    </div>
  `;

  const readSnap = () => {
    const snap = {
      w: hasWaterAny ? (document.getElementById("m-wday")?.value || "").trim() : null,
      e: hasE ? (document.getElementById("m-eday")?.value || "").trim() : null,
      g: hasG ? (document.getElementById("m-gday")?.value || "").trim() : null,
    };
    for (const svc of enabledHousing) {
      snap[svc.id] = (document.getElementById(`m-hday-${svc.id}`)?.value || "").trim();
    }
    return JSON.stringify(snap);
  };

  openModal(`📅 Дни подачи показаний — ${propShort(apt)}`, bodyHtml, [
    {
      id: "modal-save-days",
      label: "💾 Сохранить",
      disabled: true,
      onClick: async () => {
        const body = {};
        if (hasWaterAny) {
          const v = (document.getElementById("m-wday")?.value || "").trim();
          body.water_submission_day = v ? Number(v) : null;
        }
        if (hasE) {
          const v = (document.getElementById("m-eday")?.value || "").trim();
          body.electricity_submission_day = v ? Number(v) : null;
        }
        if (hasG) {
          const v = (document.getElementById("m-gday")?.value || "").trim();
          body.gas_submission_day = v ? Number(v) : null;
        }
        for (const svc of enabledHousing) {
          const v = (document.getElementById(`m-hday-${svc.id}`)?.value || "").trim();
          body[`${svc.id}_submission_day`] = v ? Number(v) : null;
        }
        try {
          await api(`/api/apartments/${aptId}/settings`, { method: "PUT", body });
          showToast("✅ Дни подачи сохранены");
          const me = await api("/api/me");
          state.apartments = me.apartments;
          renderAptSelector();
          await loadApartmentDetail(aptId);
          await renderTab();
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    { label: "Назад", cls: "btn-secondary" },
  ]);

  const initialSnap = readSnap();
  const saveBtn = document.getElementById("modal-save-days");
  const updateDirty = () => {
    if (saveBtn) saveBtn.disabled = readSnap() === initialSnap;
  };
  ["m-wday", "m-eday", "m-gday", ...enabledHousing.map(s => `m-hday-${s.id}`)].forEach(id => {
    const el = document.getElementById(id);
    el?.addEventListener("input", updateDirty);
    el?.addEventListener("change", updateDirty);
  });
}

function _formatTariffPeriod(item) {
  const fromStr = item.effective_year && item.effective_month
    ? `${MONTH_RU[item.effective_month]} ${item.effective_year}`
    : item.effective_from;
  if (item.is_future) {
    if (item.effective_to_year && item.effective_to_month) {
      return `с ${fromStr} до ${MONTH_RU[item.effective_to_month]} ${item.effective_to_year} (запланирован)`;
    }
    return `с ${fromStr} (запланирован)`;
  }
  if (item.effective_to_year && item.effective_to_month) {
    const rangeStr = `с ${fromStr} до ${MONTH_RU[item.effective_to_month]} ${item.effective_to_year}`;
    return item.is_active ? `${rangeStr} — действует` : rangeStr;
  }
  return `с ${fromStr} — действует`;
}

function openAddHistoricalTariffModal(aptId, category = "meters") {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId) return;

  const isHousing = category === "housing";
  const now = new Date();
  const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const defYear = prevMonthDate.getFullYear();
  const defMonth = prevMonthDate.getMonth() + 1;

  const fields = [];
  const fieldIds = [];
  if (isHousing) {
    const fixedServices = getFixedHousingServices(apt);
    for (const svc of fixedServices) {
      fields.push(`<div class="field"><label>${esc(svc.label)} (₽/мес)</label><input type="text" inputmode="decimal" id="ht-${svc.id}" placeholder="Не изменять" /></div>`);
      fieldIds.push(svc.id);
    }
  } else {
    const checked = new Set(getEnabledMeters(apt));
    const hasDomW = checked.has("cold_water") || checked.has("hot_water");
    const isIrrAfterCold = (apt.irrigation_mode || "parallel") === "after_cold";
    for (const m of METER_META.filter(x => x.id === "cold_water" || x.id === "hot_water")) {
      if (checked.has(m.id)) {
        fields.push(`<div class="field"><label>${esc(m.tariffLabel)}</label><input type="text" inputmode="decimal" id="ht-${m.id}" placeholder="Не изменять" /></div>`);
        fieldIds.push(m.id);
      }
    }
    if (hasDomW) {
      fields.push(`<div class="field"><label>🚰 Водоотведение (руб/м³)</label><input type="text" inputmode="decimal" id="ht-sewerage" placeholder="Не изменять" /></div>`);
      fieldIds.push("sewerage");
    }
    if (checked.has("irrigation") && !isIrrAfterCold) {
      const m = METER_META.find(x => x.id === "irrigation");
      fields.push(`<div class="field"><label>${esc(m.tariffLabel)}</label><input type="text" inputmode="decimal" id="ht-${m.id}" placeholder="Не изменять" /></div>`);
      fieldIds.push(m.id);
    }
    for (const m of METER_META.filter(x => x.group !== "water")) {
      if (checked.has(m.id)) {
        fields.push(`<div class="field"><label>${esc(m.tariffLabel)}</label><input type="text" inputmode="decimal" id="ht-${m.id}" placeholder="Не изменять" /></div>`);
        fieldIds.push(m.id);
      }
    }
  }

  const bodyHtml = `
    <p class="small muted">Укажите месяц и год начала действия тарифа за прошлый период. Окончанием его действия автоматически станет дата начала следующего тарифа по этой позиции.</p>
    <div class="field mt-8">
      <label>📅 Начало действия тарифа</label>
      <div class="month-year-grid">
        <select id="ht-month">${buildMonthOptions(defMonth)}</select>
        <select id="ht-year">${buildYearOptions(defYear, 2010, now.getFullYear())}</select>
      </div>
    </div>
    <div class="${isHousing ? "" : "grid-2"}">${fields.join("") || (isHousing ? '<p class="small muted">Нет подключённых услуг с фиксированным тарифом.</p>' : '<p class="small muted">Нет подключённых позиций.</p>')}</div>
  `;

  openModal(`➕ Тариф за прошлый период — ${propShort(apt)}`, bodyHtml, [
    {
      id: "modal-save-hist-tariffs",
      label: "💾 Сохранить",
      disabled: true,
      onClick: async () => {
        const year = Number(document.getElementById("ht-year")?.value);
        const month = Number(document.getElementById("ht-month")?.value);
        const tariffsPayload = {};
        for (const fid of fieldIds) {
          const el = document.getElementById(`ht-${fid}`);
          if (!el) continue;
          const val = el.value.trim();
          if (val) tariffsPayload[fid] = val;
        }
        if (!Object.keys(tariffsPayload).length) {
          showToast("Введите хотя бы один тариф", "error");
          return false;
        }
        try {
          await api(`/api/apartments/${aptId}/tariffs/history`, {
            method: "POST",
            body: { year, month, tariffs: tariffsPayload },
          });
          showToast("✅ Исторический тариф сохранён");
          await loadApartmentDetail(aptId);
          closeModal(true);
          openTariffHistoryModal(aptId, false, category);
          return false;
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    {
      label: "Назад",
      cls: "btn-secondary",
      onClick: () => {
        closeModal(true);
        openTariffHistoryModal(aptId, false, category);
        return false;
      },
    },
  ]);

  const saveBtn = document.getElementById("modal-save-hist-tariffs");
  const updateReady = () => {
    const anyFilled = fieldIds.some(fid => Boolean((document.getElementById(`ht-${fid}`)?.value || "").trim()));
    if (saveBtn) saveBtn.disabled = !anyFilled;
  };
  fieldIds.forEach(fid => {
    document.getElementById(`ht-${fid}`)?.addEventListener("input", updateReady);
  });
}

function openEditTariffEntryModal(aptId, item, category = "meters") {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId || !item) return;

  const now = new Date();
  const initYear = Number(item.effective_year) || now.getFullYear();
  const initMonth = Number(item.effective_month) || (now.getMonth() + 1);
  const initRateStr = String(item.rate ?? "");

  const bodyHtml = `
    <p class="small muted">Позиция: <b>${esc(item.label)}</b></p>
    <div class="field mt-8">
      <label>📅 Начало действия тарифа</label>
      <div class="month-year-grid">
        <select id="et-eff-month">${buildMonthOptions(initMonth)}</select>
        <select id="et-eff-year">${buildYearOptions(initYear, 2010, now.getFullYear() + 1)}</select>
      </div>
    </div>
    <div class="field" style="margin-bottom:0">
      <label>💰 Тариф (руб)</label>
      <input type="text" inputmode="decimal" id="et-rate" value="${esc(initRateStr)}" placeholder="Введите ставку" />
    </div>
  `;

  const readSnap = () => JSON.stringify({
    m: String(document.getElementById("et-eff-month")?.value || ""),
    y: String(document.getElementById("et-eff-year")?.value || ""),
    r: (document.getElementById("et-rate")?.value || "").trim().replace(",", "."),
  });

  openModal("✏️ Редактировать тариф", bodyHtml, [
    {
      id: "modal-save-edit-tariff",
      label: "💾 Сохранить",
      disabled: true,
      onClick: async () => {
        const rateVal = (document.getElementById("et-rate")?.value || "").trim();
        if (!rateVal) {
          showToast("Введите значение тарифа", "error");
          return false;
        }
        const year = Number(document.getElementById("et-eff-year")?.value);
        const month = Number(document.getElementById("et-eff-month")?.value);
        try {
          await api(`/api/apartments/${aptId}/tariffs/history/${item.id}`, {
            method: "PUT",
            body: { year, month, rate: rateVal },
          });
          showToast("✅ Тариф обновлён");
          await loadApartmentDetail(aptId);
          closeModal(true);
          openTariffHistoryModal(aptId, true, category);
          return false;
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    {
      label: "Назад",
      cls: "btn-secondary",
      onClick: () => {
        closeModal(true);
        openTariffHistoryModal(aptId, true, category);
        return false;
      },
    },
  ]);

  const initialSnap = readSnap();
  const saveBtn = document.getElementById("modal-save-edit-tariff");
  const updateDirty = () => {
    const rateVal = (document.getElementById("et-rate")?.value || "").trim();
    if (saveBtn) saveBtn.disabled = !rateVal || readSnap() === initialSnap;
  };
  document.getElementById("et-rate")?.addEventListener("input", updateDirty);
  document.getElementById("et-eff-month")?.addEventListener("change", updateDirty);
  document.getElementById("et-eff-year")?.addEventListener("change", updateDirty);
}

async function openTariffHistoryModal(aptId, initialEditMode = false, category = "meters") {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId) return;
  const isHousing = category === "housing";
  try {
    const res = await api(`/api/apartments/${aptId}/tariffs/history?category=${encodeURIComponent(category)}`);
    const items = Array.isArray(res.items) ? res.items : [];
    const itemsById = new Map(items.map(i => [i.id, i]));
    let editMode = Boolean(initialEditMode) && items.length > 0;

    const listHtml = items.length
      ? items.map(i => `
          <div class="table-row tariff-hist-row">
            <div class="tariff-hist-info">
              <div class="bold">${esc(i.label)}</div>
              <div class="small muted">${esc(_formatTariffPeriod(i))}</div>
            </div>
            <div class="tariff-hist-right">
              <b class="tariff-hist-rate">${fmtNum(isHousing ? Math.round(i.rate) : i.rate)} ₽</b>
              <div class="tariff-hist-actions ${editMode ? "" : "hidden"}">
                <button type="button" class="btn btn-secondary btn-xs edit-tariff-hist-btn" data-tid="${i.id}" title="Редактировать" aria-label="Редактировать">✏️</button>
                <button type="button" class="btn btn-danger btn-xs del-tariff-hist-btn" data-tid="${i.id}" title="Удалить" aria-label="Удалить">🗑</button>
              </div>
            </div>
          </div>`).join("")
      : `<p class="muted">${isHousing && !getFixedHousingServices(apt).length ? "Нет услуг с фиксированным тарифом. Архив нефиксированных услуг находится в разделе «Начальные показания → История показаний»." : "История тарифов пуста."}</p>`;

    const canAddHist = !isHousing || getFixedHousingServices(apt).length > 0;
    openModal(`📋 История тарифов — ${propShort(apt)}`, `
      ${canAddHist ? `<div style="margin-bottom:10px"><button type="button" class="btn btn-secondary" id="btn-add-hist-tariff">➕ Внести тариф за прошлый период</button></div>` : ""}
      <div id="tariff-hist-list" style="max-height:46vh;overflow:auto">${listHtml}</div>
    `, [
      {
        id: "btn-toggle-edit-tariff-hist",
        label: editMode ? "✓ Готово" : "✏️ Редактировать архивный тариф",
        cls: editMode ? "" : "btn-secondary",
        disabled: !items.length,
        onClick: () => false,
      },
      {
        id: "btn-back-tariff-hist",
        label: "Назад",
        cls: "btn-secondary",
        onClick: () => {
          haptic("light");
          closeModal(true);
          if (isHousing) openHousingServicesModal(aptId);
          else openTariffsModal(aptId);
          return false;
        },
      },
    ], { stackActions: true });

    const toggleBtn = document.getElementById("btn-toggle-edit-tariff-hist");
    if (toggleBtn) {
      toggleBtn.onclick = () => {
        if (!items.length || state.modalBusy) return;
        haptic("light");
        editMode = !editMode;
        toggleBtn.textContent = editMode ? "✓ Готово" : "✏️ Редактировать архивный тариф";
        toggleBtn.className = editMode ? "btn" : "btn btn-secondary";
        document.querySelectorAll("#tariff-hist-list .tariff-hist-actions").forEach(el => {
          el.classList.toggle("hidden", !editMode);
        });
      };
    }

    document.getElementById("btn-add-hist-tariff")?.addEventListener("click", () => {
      haptic("light");
      closeModal(true);
      openAddHistoricalTariffModal(aptId, category);
    });

    document.querySelectorAll("#tariff-hist-list .edit-tariff-hist-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const item = itemsById.get(Number(btn.dataset.tid));
        if (!item) return;
        haptic("light");
        closeModal(true);
        openEditTariffEntryModal(aptId, item, category);
      });
    });

    document.querySelectorAll("#tariff-hist-list .del-tariff-hist-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const item = itemsById.get(Number(btn.dataset.tid));
        if (!item) return;
        haptic("light");
        closeModal(true);
        openModal("🗑 Удалить тариф?", `
          <p>Удалить запись тарифа <b>${esc(item.label)}</b> (${fmtNum(isHousing ? Math.round(item.rate) : item.rate)} ₽, ${esc(_formatTariffPeriod(item))})?</p>
          <p class="small muted">Расчёты за соответствующие месяцы будут пересчитаны по оставшимся тарифам.</p>
        `, [
          {
            label: "🗑 Удалить",
            cls: "btn-danger",
            onClick: async () => {
              try {
                await api(`/api/apartments/${aptId}/tariffs/history/${item.id}`, { method: "DELETE" });
                showToast("✅ Тариф удалён");
                await loadApartmentDetail(aptId);
                closeModal(true);
                openTariffHistoryModal(aptId, true, category);
                return false;
              } catch (err) {
                showToast("❌ " + err.message, "error");
                return false;
              }
            },
          },
          {
            label: "Назад",
            cls: "btn-secondary",
            onClick: () => {
              closeModal(true);
              openTariffHistoryModal(aptId, true, category);
              return false;
            },
          },
        ]);
      });
    });
  } catch (err) {
    showToast("❌ " + err.message, "error");
  }
}

function openHousingServicesModal(aptId) {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId) return;
  const hTariffs = state.aptDetail?.housing_tariffs || {};
  const hDates = state.aptDetail?.housing_tariff_effective_from || {};

  const activeIsoDates = Object.values(hDates).filter(Boolean).sort();
  const latestEffIso = activeIsoDates.length ? activeIsoDates[activeIsoDates.length - 1] : null;
  const now = new Date();
  let initEffYear = now.getFullYear();
  let initEffMonth = now.getMonth() + 1;
  let currentEffHint = "";
  if (latestEffIso) {
    const [ey, em] = latestEffIso.split("-").map(Number);
    if (ey && em) {
      initEffYear = ey;
      initEffMonth = em;
      currentEffHint = `Текущие значения действуют с ${MONTH_FULL_RU[em]} ${ey}. При смене выберите новый месяц и год — прежние сохранятся в истории.`;
    }
  }

  const cardsHtml = HOUSING_SERVICE_META.map(svc => {
    const isEnabled = Boolean(apt[`${svc.id}_enabled`]);
    const isFixed = apt[`${svc.id}_fixed`] !== false;
    const rateVal = hTariffs[svc.id] !== null && hTariffs[svc.id] !== undefined ? String(hTariffs[svc.id]) : "";
    return `
      <div class="housing-service-card">
        <label class="housing-service-head">
          <input type="checkbox" id="hs-en-${svc.id}" ${isEnabled ? "checked" : ""} />
          <span>${esc(svc.label)}</span>
        </label>
        <div id="hs-body-${svc.id}" class="housing-service-body ${isEnabled ? "" : "hidden"}">
          <div class="field" style="margin-bottom:0">
            <label id="hs-rate-lbl-${svc.id}">${isFixed ? "Сумма в месяц (₽)" : "Ориентир суммы в месяц (₽)"}</label>
            <input type="text" inputmode="decimal" id="hs-rate-${svc.id}" value="${esc(rateVal)}" placeholder="Например: 1500" />
          </div>
          <label class="housing-fixed-row">
            <span>Фиксированный тариф</span>
            <span class="toggle-switch">
              <input type="checkbox" id="hs-fix-${svc.id}" ${isFixed ? "checked" : ""} />
              <span class="toggle-slider"></span>
            </span>
          </label>
          <div id="hs-fix-hint-${svc.id}" class="small muted">${isFixed ? "Каждый месяц автоматически начисляется указанная сумма." : "Услуга появится в разделе «💧 Подать», а введённая сумма будет показана как ориентир."}</div>
        </div>
      </div>`;
  }).join("");

  const bodyHtml = `
    <div style="margin-bottom:10px">
      <button type="button" class="btn btn-secondary" id="btn-housing-tariff-hist">📋 История тарифов</button>
    </div>
    <div class="field">
      <label>📅 Начало действия тарифа</label>
      <div class="month-year-grid">
        <select id="hs-eff-month">${buildMonthOptions(initEffMonth)}</select>
        <select id="hs-eff-year">${buildYearOptions(initEffYear, 2010, now.getFullYear() + 1)}</select>
      </div>
      ${currentEffHint ? `<div class="small muted">${esc(currentEffHint)}</div>` : ""}
    </div>
    ${cardsHtml}
  `;

  const readSnap = () => {
    const snap = {
      eff_m: String(document.getElementById("hs-eff-month")?.value || ""),
      eff_y: String(document.getElementById("hs-eff-year")?.value || ""),
    };
    for (const svc of HOUSING_SERVICE_META) {
      snap[`${svc.id}_en`] = Boolean(document.getElementById(`hs-en-${svc.id}`)?.checked);
      snap[`${svc.id}_fix`] = Boolean(document.getElementById(`hs-fix-${svc.id}`)?.checked);
      snap[`${svc.id}_rate`] = (document.getElementById(`hs-rate-${svc.id}`)?.value || "").trim().replace(",", ".");
    }
    return JSON.stringify(snap);
  };

  openModal(`🏢 Капремонт, вывоз мусора, УК — ${propShort(apt)}`, bodyHtml, [
    {
      id: "modal-save-housing-services",
      label: "💾 Сохранить",
      disabled: true,
      onClick: async () => {
        const payload = {
          effective_year: Number(document.getElementById("hs-eff-year")?.value),
          effective_month: Number(document.getElementById("hs-eff-month")?.value),
        };
        for (const svc of HOUSING_SERVICE_META) {
          const en = Boolean(document.getElementById(`hs-en-${svc.id}`)?.checked);
          const fix = Boolean(document.getElementById(`hs-fix-${svc.id}`)?.checked);
          const rawRate = (document.getElementById(`hs-rate-${svc.id}`)?.value || "").trim();
          payload[`${svc.id}_enabled`] = en;
          payload[`${svc.id}_fixed`] = fix;
          if (en && rawRate) {
            payload[`${svc.id}_rate`] = rawRate;
          }
        }
        try {
          await api(`/api/apartments/${aptId}/housing-services`, {
            method: "PUT",
            body: payload,
          });
          showToast("✅ Настройки услуг сохранены");
          const me = await api("/api/me");
          state.apartments = me.apartments;
          renderAptSelector();
          await loadApartmentDetail(aptId);
          await renderTab();
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    { label: "Назад", cls: "btn-secondary" },
  ]);

  const initialSnap = readSnap();
  const saveBtn = document.getElementById("modal-save-housing-services");
  const updateDirty = () => {
    if (saveBtn) saveBtn.disabled = readSnap() === initialSnap;
  };

  for (const svc of HOUSING_SERVICE_META) {
    const enCb = document.getElementById(`hs-en-${svc.id}`);
    const bodyEl = document.getElementById(`hs-body-${svc.id}`);
    const fixCb = document.getElementById(`hs-fix-${svc.id}`);
    const rateEl = document.getElementById(`hs-rate-${svc.id}`);
    const rateLbl = document.getElementById(`hs-rate-lbl-${svc.id}`);
    const fixHint = document.getElementById(`hs-fix-hint-${svc.id}`);

    enCb?.addEventListener("change", () => {
      haptic("light");
      bodyEl?.classList.toggle("hidden", !enCb.checked);
      updateDirty();
    });
    fixCb?.addEventListener("change", () => {
      haptic("light");
      if (rateLbl) rateLbl.textContent = fixCb.checked ? "Сумма в месяц (₽)" : "Ориентир суммы в месяц (₽)";
      if (fixHint) {
        fixHint.textContent = fixCb.checked
          ? "Каждый месяц автоматически начисляется указанная сумма."
          : "Услуга появится в разделе «💧 Подать», а введённая сумма будет показана как ориентир.";
      }
      updateDirty();
    });
    rateEl?.addEventListener("input", updateDirty);
  }
  document.getElementById("hs-eff-month")?.addEventListener("change", updateDirty);
  document.getElementById("hs-eff-year")?.addEventListener("change", updateDirty);

  document.getElementById("btn-housing-tariff-hist")?.addEventListener("click", () => {
    haptic("light");
    closeModal(true);
    openTariffHistoryModal(aptId, false, "housing");
  });
}

function openTariffsModal(aptId) {
  const apt = state.aptDetail?.apartment;
  const tariffs = state.aptDetail?.tariffs || {};
  const tariffDates = state.aptDetail?.tariff_effective_from || {};
  if (!apt || apt.id !== aptId) return;

  const checked = new Set(getEnabledMeters(apt));
  const hasDomW = checked.has("cold_water") || checked.has("hot_water");
  const isIrrAfterCold = (apt.irrigation_mode || "parallel") === "after_cold";
  const sewPlaceholder = checked.has("irrigation") && isIrrAfterCold
    ? (checked.has("hot_water") ? "ХВС + ГВС минус Полив" : "ХВС минус Полив")
    : (checked.has("hot_water") ? "ХВС + ГВС" : "ХВС");

  // Resolve latest effective_from among currently active tariffs for display
  const activeIsoDates = Object.values(tariffDates).filter(Boolean).sort();
  const latestEffIso = activeIsoDates.length ? activeIsoDates[activeIsoDates.length - 1] : null;
  const now = new Date();
  let initEffYear = now.getFullYear();
  let initEffMonth = now.getMonth() + 1;
  let currentEffHint = "";
  if (latestEffIso) {
    const [ey, em] = latestEffIso.split("-").map(Number);
    if (ey && em) {
      initEffYear = ey;
      initEffMonth = em;
      currentEffHint = `Текущие тарифы действуют с ${MONTH_FULL_RU[em]} ${ey}. При смене тарифа выберите новый месяц и год — прежний тариф сохранится в истории.`;
    }
  }

  const fields = [];
  for (const m of METER_META.filter(x => x.id === "cold_water" || x.id === "hot_water")) {
    if (checked.has(m.id)) {
      fields.push(`<div class="field"><label>${esc(m.tariffLabel)}</label><input type="text" inputmode="decimal" id="t-${m.id}" value="${tariffs[m.id] ?? ""}" /></div>`);
    }
  }
  if (hasDomW) {
    fields.push(`<div class="field"><label>🚰 Водоотведение (руб/м³)</label><input type="text" inputmode="decimal" id="t-sewerage" placeholder="${esc(sewPlaceholder)}" value="${tariffs.sewerage ? tariffs.sewerage : ""}" /></div>`);
  }
  if (checked.has("irrigation") && !isIrrAfterCold) {
    const m = METER_META.find(x => x.id === "irrigation");
    fields.push(`<div class="field"><label>${esc(m.tariffLabel)}</label><input type="text" inputmode="decimal" id="t-${m.id}" value="${tariffs[m.id] ?? ""}" /></div>`);
  }
  for (const m of METER_META.filter(x => x.group !== "water")) {
    if (checked.has(m.id)) {
      fields.push(`<div class="field"><label>${esc(m.tariffLabel)}</label><input type="text" inputmode="decimal" id="t-${m.id}" value="${tariffs[m.id] ?? ""}" /></div>`);
    }
  }

  const bodyHtml = `
    <div style="margin-bottom:10px">
      <button type="button" class="btn btn-secondary" id="btn-tariff-hist">📋 История тарифов</button>
    </div>
    <div class="field">
      <label>📅 Начало действия тарифа</label>
      <div class="month-year-grid">
        <select id="t-eff-month">${buildMonthOptions(initEffMonth)}</select>
        <select id="t-eff-year">${buildYearOptions(initEffYear, 2010, now.getFullYear() + 1)}</select>
      </div>
      ${currentEffHint ? `<div class="small muted">${esc(currentEffHint)}</div>` : ""}
    </div>
    <div class="grid-2">${fields.join("") || '<p class="small muted">Нет подключённых счётчиков с отдельным тарифом.</p>'}</div>
    <div id="tariff-clear-err" class="inline-error mt-8 hidden"></div>
  `;

  const readSnap = () => {
    const snap = {
      eff_m: String(document.getElementById("t-eff-month")?.value || ""),
      eff_y: String(document.getElementById("t-eff-year")?.value || ""),
    };
    for (const m of METER_META) {
      const el = document.getElementById(`t-${m.id}`);
      if (el) snap[m.id] = el.value.trim().replace(",", ".");
    }
    const sewEl = document.getElementById("t-sewerage");
    if (sewEl) snap.sewerage = sewEl.value.trim().replace(",", ".");
    return JSON.stringify(snap);
  };

  openModal(`💰 Тарифы — ${propShort(apt)}`, bodyHtml, [
    {
      id: "modal-save-tariffs",
      label: "💾 Сохранить",
      disabled: true,
      onClick: async () => {
        const tariffsPayload = {};
        for (const m of METER_META) {
          const el = document.getElementById(`t-${m.id}`);
          if (!el) continue;
          const val = el.value.trim();
          if (val) tariffsPayload[m.id] = val;
        }
        const sewEl = document.getElementById("t-sewerage");
        if (sewEl) {
          const sewVal = sewEl.value.trim();
          if (sewVal) {
            tariffsPayload.sewerage = sewVal;
          } else if (tariffs.sewerage !== null && tariffs.sewerage !== undefined && tariffs.sewerage > 0) {
            tariffsPayload.sewerage = "0";
          }
        }
        const effYear = Number(document.getElementById("t-eff-year")?.value);
        const effMonth = Number(document.getElementById("t-eff-month")?.value);
        try {
          await api(`/api/apartments/${aptId}/settings`, {
            method: "PUT",
            body: {
              tariffs: tariffsPayload,
              tariff_effective_year: effYear,
              tariff_effective_month: effMonth,
            },
          });
          showToast("✅ Тарифы сохранены");
          await loadApartmentDetail(aptId);
          await renderTab();
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    { label: "Назад", cls: "btn-secondary" },
  ]);

  const initialSnap = readSnap();
  const saveBtn = document.getElementById("modal-save-tariffs");
  const tariffErrEl = document.getElementById("tariff-clear-err");
  const updateDirty = () => {
    let clearedLabel = null;
    for (const m of METER_META) {
      const el = document.getElementById(`t-${m.id}`);
      if (!el) continue;
      const hadSaved = tariffs[m.id] !== null && tariffs[m.id] !== undefined && String(tariffs[m.id]).trim() !== "";
      if (hadSaved && el.value.trim() === "") {
        clearedLabel = m.plain;
        break;
      }
    }
    if (tariffErrEl) {
      if (clearedLabel) {
        tariffErrEl.textContent = `Тариф для «${clearedLabel}» уже задан и не может быть очищен — укажите значение.`;
        tariffErrEl.classList.remove("hidden");
      } else {
        tariffErrEl.textContent = "";
        tariffErrEl.classList.add("hidden");
      }
    }
    if (saveBtn) saveBtn.disabled = Boolean(clearedLabel) || readSnap() === initialSnap;
  };
  ["t-sewerage", ...METER_META.map(m => `t-${m.id}`)].forEach(id => {
    document.getElementById(id)?.addEventListener("input", updateDirty);
  });
  document.getElementById("t-eff-month")?.addEventListener("change", updateDirty);
  document.getElementById("t-eff-year")?.addEventListener("change", updateDirty);

  document.getElementById("btn-tariff-hist")?.addEventListener("click", () => {
    closeModal(true);
    openTariffHistoryModal(aptId, false, "meters");
  });
}

function openHistoricalReadingsModal(aptId, initialYear = null, initialMonth = null) {
  const apt = state.aptDetail?.apartment;
  if (!apt || apt.id !== aptId) return;
  const enabled = getEnabledMeters(apt);
  const enabledMeta = METER_META.filter(m => enabled.includes(m.id));
  const nonFixedHousing = getNonFixedHousingServices(apt);
  if (!enabledMeta.length && !nonFixedHousing.length) {
    return showToast("Для объекта не подключено ни одного счётчика или нефиксированной услуги", "error");
  }

  const now = new Date();
  const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const selectedYear = Number.isInteger(initialYear) ? initialYear : prevMonthDate.getFullYear();
  const selectedMonth = Number.isInteger(initialMonth) ? initialMonth : (prevMonthDate.getMonth() + 1);
  let loadSeq = 0;

  const parseHistoricalAmount = (raw) => {
    const s = String(raw ?? "").trim().replace(/[\s\u00A0\u202F]+/g, "").replace(",", ".");
    if (!s) return { empty: true, ok: true, value: null, rawStr: "" };
    if (!/^\d+(\.\d+)?$/.test(s)) return { empty: false, ok: false, error: "Введите неотрицательное число" };
    const num = Number(s);
    if (!Number.isFinite(num) || num < 0 || num > 100000000) return { empty: false, ok: false, error: "Некорректная сумма" };
    return { empty: false, ok: true, value: Math.round(num), rawStr: s };
  };

  const fieldsHtml = enabledMeta.map(m => `
    <div class="field">
      <label>${esc(m.label)} (${esc(m.unit)})</label>
      <input type="text" inputmode="numeric" autocomplete="off" class="int-mask" id="hr-${m.id}" placeholder="Не изменять" />
    </div>
  `).join("");

  const housingFieldsHtml = nonFixedHousing.length
    ? `
      <div class="grid-2">
        ${nonFixedHousing.map(svc => `
          <div class="field ${svc.id === "management_company" ? "field-wide" : ""}">
            <label>${esc(svc.label)} (₽)</label>
            <input type="text" inputmode="decimal" autocomplete="off" id="hr-hs-${svc.id}" placeholder="Не изменять" />
          </div>
        `).join("")}
      </div>`
    : "";

  const bodyHtml = `
    <p class="small muted">Выберите любой прошлый месяц и год и внесите показания счётчиков${nonFixedHousing.length ? " и/или стоимость нефиксированных услуг" : ""} — данные сразу отразятся в разделе «📈 Статистика».</p>
    <div class="field mt-8">
      <label>📅 Месяц и год</label>
      <div class="month-year-grid">
        <select id="hr-month">${buildMonthOptions(selectedMonth)}</select>
        <select id="hr-year">${buildYearOptions(selectedYear, 2010, now.getFullYear())}</select>
      </div>
    </div>
    <div id="hr-existing-hint" class="small muted" style="margin-bottom:8px"></div>
    ${fieldsHtml ? `<div class="grid-2">${fieldsHtml}</div>` : ""}
    ${housingFieldsHtml}
  `;

  const clearHistoricalInputs = () => {
    enabledMeta.forEach(m => {
      const el = document.getElementById(`hr-${m.id}`);
      if (el) {
        el.value = "";
        el.classList.remove("input-error");
      }
    });
    nonFixedHousing.forEach(svc => {
      const el = document.getElementById(`hr-hs-${svc.id}`);
      if (el) {
        el.value = "";
        el.classList.remove("input-error");
      }
    });
  };

  const submitHistorical = async (
    year,
    month,
    payloadMap,
    forceReplace = false,
    allowChronology = false,
    fromConfirm = false,
  ) => {
    try {
      const res = await api(`/api/apartments/${aptId}/readings/historical`, {
        method: "POST",
        body: {
          year,
          month,
          ...payloadMap,
          force_replace: forceReplace,
          allow_chronology_override: allowChronology,
        },
      });
      if (res.needs_confirm_replace) {
        setTimeout(() => {
          openModal("⚠️ Заменить данные за месяц?", `<p>${esc(res.warning)}</p>`, [
            {
              label: "Заменить",
              onClick: () => submitHistorical(year, month, payloadMap, true, allowChronology, true),
            },
            {
              label: "Отмена",
              cls: "btn-secondary",
              onClick: () => {
                closeModal(true);
                openHistoricalReadingsModal(aptId, year, month);
                return false;
              },
            },
          ]);
        }, 0);
        return false;
      }
      if (res.needs_confirm_chronology) {
        const warnHtml = String(res.warning || "")
          .split("\n")
          .filter(Boolean)
          .map(ln => `<p>${esc(ln)}</p>`)
          .join("");
        setTimeout(() => {
          openModal("⚠️ Проверка хронологии показаний", warnHtml, [
            {
              label: "Сохранить",
              onClick: () => submitHistorical(year, month, payloadMap, true, true, true),
            },
            {
              label: "Отмена",
              cls: "btn-secondary",
              onClick: () => {
                closeModal(true);
                openHistoricalReadingsModal(aptId, year, month);
                return false;
              },
            },
          ]);
        }, 0);
        return false;
      }
      showToast(`✅ Данные за ${MONTH_FULL_RU[month]} ${year} сохранены`);
      await loadApartmentDetail(aptId);
      await renderTab();
      if (fromConfirm) {
        closeModal(true);
        openHistoricalReadingsModal(aptId, year, month);
        return false;
      }
      clearHistoricalInputs();
      await refreshExistingForMonth();
      setTimeout(updateReady, 0);
      return false;
    } catch (err) {
      showToast("❌ " + err.message, "error");
      return false;
    }
  };

  openModal(`📜 История показаний — ${propShort(apt)}`, bodyHtml, [
    {
      id: "modal-save-hist-readings",
      label: "💾 Сохранить",
      disabled: true,
      onClick: async () => {
        const year = Number(document.getElementById("hr-year")?.value);
        const month = Number(document.getElementById("hr-month")?.value);
        const payloadMap = {};
        for (const m of enabledMeta) {
          const el = document.getElementById(`hr-${m.id}`);
          if (!el) continue;
          const parsed = parseIntSpaces(el.value);
          if (parsed.empty) continue;
          if (!parsed.ok) {
            showToast(`${m.plain}: ${parsed.error}`, "error");
            return false;
          }
          payloadMap[m.id] = parsed.value;
        }
        for (const svc of nonFixedHousing) {
          const el = document.getElementById(`hr-hs-${svc.id}`);
          if (!el) continue;
          const parsed = parseHistoricalAmount(el.value);
          if (parsed.empty) continue;
          if (!parsed.ok) {
            showToast(`${svc.plain}: ${parsed.error}`, "error");
            return false;
          }
          payloadMap[svc.id] = parsed.rawStr;
        }
        if (!Object.keys(payloadMap).length) {
          showToast("Введите показание счётчика или стоимость услуги", "error");
          return false;
        }
        return await submitHistorical(year, month, payloadMap, false, false, false);
      },
    },
    { label: "Назад", cls: "btn-secondary" },
  ]);

  const saveBtn = document.getElementById("modal-save-hist-readings");
  const updateReady = () => {
    let anyValid = false;
    let hasErr = false;
    for (const m of enabledMeta) {
      const el = document.getElementById(`hr-${m.id}`);
      if (!el) continue;
      const p = parseIntSpaces(el.value);
      if (!p.empty && !p.ok) { hasErr = true; break; }
      if (!p.empty && p.ok) anyValid = true;
    }
    if (!hasErr) {
      for (const svc of nonFixedHousing) {
        const el = document.getElementById(`hr-hs-${svc.id}`);
        if (!el) continue;
        const p = parseHistoricalAmount(el.value);
        el.classList.toggle("input-error", !p.empty && !p.ok);
        if (!p.empty && !p.ok) { hasErr = true; break; }
        if (!p.empty && p.ok) anyValid = true;
      }
    }
    if (saveBtn) saveBtn.disabled = hasErr || !anyValid;
  };

  enabledMeta.forEach(m => {
    const el = document.getElementById(`hr-${m.id}`);
    attachIntMask(el);
    el?.addEventListener("input", updateReady);
  });
  nonFixedHousing.forEach(svc => {
    document.getElementById(`hr-hs-${svc.id}`)?.addEventListener("input", updateReady);
  });

  const refreshExistingForMonth = async () => {
    const y = Number(document.getElementById("hr-year")?.value);
    const m = Number(document.getElementById("hr-month")?.value);
    const seq = ++loadSeq;
    const hintEl = document.getElementById("hr-existing-hint");
    if (hintEl) hintEl.textContent = "Проверяю сохранённые данные...";
    try {
      const resp = await api(`/api/apartments/${aptId}/history?year=${y}&month=${m}`);
      if (seq !== loadSeq) return;
      const latestByMt = {};
      for (const r of (resp.readings || [])) {
        if (!r.is_replacement_init && latestByMt[r.meter_type] === undefined) {
          latestByMt[r.meter_type] = r.value;
        }
      }
      const existingParts = [];
      for (const meta of enabledMeta) {
        const el = document.getElementById(`hr-${meta.id}`);
        if (latestByMt[meta.id] !== undefined) {
          existingParts.push(`${meta.plain}: ${fmtNum(latestByMt[meta.id])}`);
          if (el) el.placeholder = `Сейчас: ${formatIntSpaces(latestByMt[meta.id])}`;
        } else if (el) {
          el.placeholder = "Не задано";
        }
      }
      const hsMap = resp.billing?.housing_services || {};
      for (const svc of nonFixedHousing) {
        const el = document.getElementById(`hr-hs-${svc.id}`);
        const hs = hsMap[svc.id];
        if (hs && hs.from_charge) {
          existingParts.push(`${svc.plain}: ${fmtNum(hs.amount)} ₽`);
          if (el) el.placeholder = `Сейчас: ${formatIntSpaces(hs.amount)} ₽`;
        } else if (hs && hs.reference_amount !== null && hs.reference_amount !== undefined) {
          if (el) el.placeholder = `Ориентир: ${formatIntSpaces(hs.reference_amount)} ₽`;
        } else if (el) {
          el.placeholder = "Не задано";
        }
      }
      if (hintEl) {
        hintEl.textContent = existingParts.length
          ? `Уже внесено за ${MONTH_RU[m]} ${y}: ${existingParts.join(" · ")}`
          : `За ${MONTH_RU[m]} ${y} данные ещё не вносились.`;
      }
    } catch (_) {
      if (seq === loadSeq && hintEl) hintEl.textContent = "";
    }
  };

  document.getElementById("hr-month")?.addEventListener("change", refreshExistingForMonth);
  document.getElementById("hr-year")?.addEventListener("change", refreshExistingForMonth);
  refreshExistingForMonth();
}

// ── Properties (Недвижимость) ─────────────────────────────────────────
function detectElectricityMode(enabledMeters) {
  return enabledMeters.some(m => MULTI_ELEC_IDS.includes(m)) ? "multi" : "single";
}

const IRRIGATION_MODE_HINTS = {
  after_cold: "Цена воды на полив = цене ХВС (отдельный тариф не нужен). Водоотведение = ХВС минус Полив.",
  parallel: "Задаётся отдельный тариф «Полив» (руб/м³). Расчёт полива идёт отдельно, без учёта в водоотведении.",
};

function renderMeterSelectorHtml(prefix, enabledMeters, propertyType = "apartment", irrigationMode = "parallel") {
  const elecMode = detectElectricityMode(enabledMeters);
  const isHouse = propertyType === "house";
  const irrMode = irrigationMode === "after_cold" ? "after_cold" : "parallel";
  const showIrrMode = isHouse && enabledMeters.includes("irrigation");

  const waterGasHtml = WATER_GAS_METERS.map(m => {
    const hiddenByType = Boolean(m.houseOnly) && !isHouse;
    const isChecked = !hiddenByType && enabledMeters.includes(m.id);
    return `
      <label class="meter-check ${hiddenByType ? "hidden" : ""}" ${m.houseOnly ? `data-${prefix}-house-only="1"` : ""}>
        <input type="checkbox" class="${prefix}-meter-cb" value="${m.id}" ${isChecked ? "checked" : ""} ${hiddenByType ? "disabled" : ""} />
        <span>${esc(m.label)}</span>
      </label>
    `;
  }).join("");

  const elecChecksHtml = ELECTRICITY_METER_META.map(m => {
    const isSingle = m.id === "t";
    const isLocked = elecMode === "single" ? !isSingle : isSingle;
    const isChecked = !isLocked && enabledMeters.includes(m.id);
    return `
      <label class="meter-check ${isLocked ? "is-disabled" : ""}" data-${prefix}-elec-label="${m.id}">
        <input type="checkbox" class="${prefix}-meter-cb" value="${m.id}" ${isChecked ? "checked" : ""} ${isLocked ? "disabled" : ""} />
        <span>${esc(m.label)}</span>
      </label>
    `;
  }).join("");

  return `
    <div class="field">
      <label>Подключённые счётчики (вода и газ)</label>
      <div class="meter-check-grid">${waterGasHtml}</div>
    </div>
    <div class="field ${showIrrMode ? "" : "hidden"}" id="${prefix}-irr-mode-wrap">
      <label>🌱 Схема подключения поливного водомера</label>
      <div class="irr-mode-picker" id="${prefix}-irr-mode-picker">
        <button type="button" class="type-btn irr-mode-btn ${irrMode === "after_cold" ? "active" : ""}" data-${prefix}-irr-mode="after_cold">Поливной водомер после водомера ХВС</button>
        <button type="button" class="type-btn irr-mode-btn ${irrMode === "parallel" ? "active" : ""}" data-${prefix}-irr-mode="parallel">Поливной водомер параллельно водомеру ХВС</button>
      </div>
      <div class="irr-mode-hint" id="${prefix}-irr-mode-hint">${IRRIGATION_MODE_HINTS[irrMode]}</div>
    </div>
    <div class="field">
      <label>⚡ Тип показаний электричества</label>
      <div class="elec-mode-picker" id="${prefix}-elec-mode-picker">
        <button type="button" class="type-btn ${elecMode === "single" ? "active" : ""}" data-${prefix}-elec-mode="single">Один тариф</button>
        <button type="button" class="type-btn ${elecMode === "multi" ? "active" : ""}" data-${prefix}-elec-mode="multi">Тарифы Т1, Т2, Т3</button>
      </div>
      <div class="meter-check-grid-4">${elecChecksHtml}</div>
    </div>
  `;
}

function wireMeterSelector(prefix, initialMode, onChange, initialIrrMode = "parallel") {
  let currentMode = initialMode;
  let currentIrrMode = initialIrrMode === "after_cold" ? "after_cold" : "parallel";

  const applyMode = (mode, autoCheck) => {
    currentMode = mode;
    document.querySelectorAll(`#${prefix}-elec-mode-picker [data-${prefix}-elec-mode]`).forEach(btn => {
      btn.classList.toggle("active", btn.getAttribute(`data-${prefix}-elec-mode`) === mode);
    });

    const singleCb = document.querySelector(`.${prefix}-meter-cb[value="t"]`);
    const singleLabel = document.querySelector(`[data-${prefix}-elec-label="t"]`);
    const multiCbs = MULTI_ELEC_IDS.map(id => ({
      cb: document.querySelector(`.${prefix}-meter-cb[value="${id}"]`),
      label: document.querySelector(`[data-${prefix}-elec-label="${id}"]`),
    }));

    if (mode === "single") {
      if (singleCb) {
        singleCb.disabled = false;
        if (autoCheck) singleCb.checked = true;
      }
      singleLabel?.classList.remove("is-disabled");
      multiCbs.forEach(({ cb, label }) => {
        if (cb) {
          cb.checked = false;
          cb.disabled = true;
        }
        label?.classList.add("is-disabled");
      });
    } else {
      if (singleCb) {
        singleCb.checked = false;
        singleCb.disabled = true;
      }
      singleLabel?.classList.add("is-disabled");
      const anyMultiChecked = multiCbs.some(({ cb }) => cb?.checked);
      multiCbs.forEach(({ cb, label }) => {
        if (cb) {
          cb.disabled = false;
          if (autoCheck && !anyMultiChecked) cb.checked = true;
        }
        label?.classList.remove("is-disabled");
      });
    }
    onChange?.();
  };

  document.querySelectorAll(`#${prefix}-elec-mode-picker [data-${prefix}-elec-mode]`).forEach(btn => {
    btn.onclick = () => {
      const nextMode = btn.getAttribute(`data-${prefix}-elec-mode`);
      if (nextMode === currentMode) return;
      haptic("light");
      applyMode(nextMode, true);
    };
  });

  const syncIrrModeVisibility = () => {
    const irrCb = document.querySelector(`.${prefix}-meter-cb[value="irrigation"]`);
    const show = Boolean(irrCb && !irrCb.disabled && irrCb.checked);
    document.getElementById(`${prefix}-irr-mode-wrap`)?.classList.toggle("hidden", !show);
  };

  document.querySelectorAll(`#${prefix}-irr-mode-picker [data-${prefix}-irr-mode]`).forEach(btn => {
    btn.onclick = () => {
      const nextIrr = btn.getAttribute(`data-${prefix}-irr-mode`);
      if (nextIrr === currentIrrMode) return;
      haptic("light");
      currentIrrMode = nextIrr;
      document.querySelectorAll(`#${prefix}-irr-mode-picker [data-${prefix}-irr-mode]`).forEach(b => {
        b.classList.toggle("active", b.getAttribute(`data-${prefix}-irr-mode`) === currentIrrMode);
      });
      const hintEl = document.getElementById(`${prefix}-irr-mode-hint`);
      if (hintEl) hintEl.textContent = IRRIGATION_MODE_HINTS[currentIrrMode] || "";
      onChange?.();
    };
  });

  document.querySelectorAll(`.${prefix}-meter-cb`).forEach(cb => {
    cb.onchange = () => {
      syncIrrModeVisibility();
      onChange?.();
    };
  });

  const setPropertyType = (ptype) => {
    const isHouse = ptype === "house";
    document.querySelectorAll(`[data-${prefix}-house-only="1"]`).forEach(label => {
      label.classList.toggle("hidden", !isHouse);
      const cb = label.querySelector("input[type='checkbox']");
      if (cb) {
        cb.disabled = !isHouse;
        if (!isHouse) cb.checked = false;
      }
    });
    syncIrrModeVisibility();
    onChange?.();
  };

  syncIrrModeVisibility();

  return {
    getMode: () => currentMode,
    getIrrigationMode: () => currentIrrMode,
    setPropertyType,
    getEnabledMeters: () =>
      Array.from(document.querySelectorAll(`.${prefix}-meter-cb:checked:not(:disabled)`)).map(cb => cb.value),
  };
}

async function openCreatePropertyModal() {
  let chosenType = "apartment";
  const initMeters = DEFAULT_NEW_METERS.slice();
  let adminFamilies = [];
  if (state.user?.role === "admin") {
    try {
      const fRes = await api("/api/families");
      adminFamilies = Array.isArray(fRes.families) ? fRes.families : [];
    } catch (_) {
      adminFamilies = [];
    }
  }
  const defaultFamId = state.aptDetail?.apartment?.family_id || adminFamilies[0]?.id || null;
  const familyPickerHtml = adminFamilies.length > 1
    ? `
      <div class="field">
        <label for="new-apt-family">👨‍👩‍👧‍👦 Семья</label>
        <select id="new-apt-family">
          ${adminFamilies.map(f => `<option value="${f.id}" ${f.id === defaultFamId ? "selected" : ""}>${esc(f.name)}</option>`).join("")}
        </select>
      </div>`
    : "";

  openModal("➕ Новый объект недвижимости", `
    ${familyPickerHtml}
    <div class="field">
      <label>Тип недвижимости</label>
      <div class="type-picker" id="new-type-picker">
        ${PROPERTY_TYPES.map(t => `
          <button type="button" class="type-btn ${t.id === chosenType ? "active" : ""}" data-ptype="${t.id}">
            ${t.icon} ${t.label}
          </button>
        `).join("")}
      </div>
    </div>
    <div class="field">
      <label id="new-prop-num-label">${getPropertyMeta(chosenType).numLabel}</label>
      <input type="text" id="new-apt-num" maxlength="50" placeholder="${getPropertyMeta(chosenType).placeholder}" />
    </div>
    ${renderMeterSelectorHtml("new", initMeters, chosenType)}
  `, [
    {
      id: "modal-create-apt-btn",
      label: "Создать",
      disabled: true,
      onClick: async () => {
        const number = document.getElementById("new-apt-num").value.trim();
        if (!number) { showToast("Укажите номер или название объекта", "error"); return false; }
        const enabledMeters = meterSelector.getEnabledMeters();
        if (!enabledMeters.length) { showToast("Выберите хотя бы один счётчик", "error"); return false; }
        const payload = {
          number,
          property_type: chosenType,
          enabled_meters: enabledMeters,
          irrigation_mode: meterSelector.getIrrigationMode(),
        };
        const famSel = document.getElementById("new-apt-family");
        if (famSel && famSel.value) {
          payload.family_id = Number(famSel.value);
        } else if (adminFamilies.length === 1) {
          payload.family_id = adminFamilies[0].id;
        }
        try {
          const res = await api("/api/apartments", {
            method: "POST",
            body: payload,
          });
          state.selectedAptId = res.apartment.id;
          showToast(`✅ Создано: ${propTitle(res.apartment)}`);
          await loadBootstrap();
        } catch (err) { showToast("❌ " + err.message, "error"); return false; }
      },
    },
    { label: "Отмена", cls: "btn-secondary" },
  ]);

  const updateCreateBtn = () => {
    const createBtn = document.getElementById("modal-create-apt-btn");
    const numVal = document.getElementById("new-apt-num")?.value.trim() || "";
    const meters = meterSelector.getEnabledMeters();
    if (createBtn) createBtn.disabled = !numVal || !meters.length;
  };

  const meterSelector = wireMeterSelector("new", detectElectricityMode(initMeters), updateCreateBtn);
  document.getElementById("new-apt-num")?.addEventListener("input", updateCreateBtn);

  document.querySelectorAll("#new-type-picker .type-btn").forEach(btn => {
    btn.onclick = () => {
      chosenType = btn.dataset.ptype;
      document.querySelectorAll("#new-type-picker .type-btn").forEach(b => b.classList.toggle("active", b === btn));
      const meta = getPropertyMeta(chosenType);
      document.getElementById("new-prop-num-label").textContent = meta.numLabel;
      document.getElementById("new-apt-num").placeholder = meta.placeholder;
      meterSelector.setPropertyType(chosenType);
    };
  });
}

async function saveApartmentOrder(newIds, root) {
  const prevApartments = state.apartments.slice();
  const byId = new Map(state.apartments.map(a => [a.id, a]));
  const reordered = newIds.map(id => byId.get(id)).filter(Boolean);
  if (reordered.length !== state.apartments.length) {
    for (const a of state.apartments) {
      if (!newIds.includes(a.id)) reordered.push(a);
    }
  }
  state.apartments = reordered;
  renderAptSelector();

  try {
    await api("/api/apartments/reorder", {
      method: "PUT",
      body: { apartment_ids: reordered.map(a => a.id) },
    });
    showToast("✅ Порядок объектов сохранён");
  } catch (err) {
    state.apartments = prevApartments;
    renderAptSelector();
    renderTab();
    showToast("❌ " + err.message, "error");
  }
}

async function moveSelectedApartment(delta, root) {
  const ids = state.apartments.map(a => a.id);
  const idx = ids.indexOf(state.selectedAptId);
  if (idx === -1) return;
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= ids.length) return;
  const [moved] = ids.splice(idx, 1);
  ids.splice(targetIdx, 0, moved);
  haptic("light");
  await saveApartmentOrder(ids, root);
  renderApartments(root);
}

function initPropertyDragAndDrop(container, root) {
  const getOrder = () => Array.from(container.querySelectorAll(".apt-chip")).map(el => Number(el.dataset.apt));

  container.addEventListener("contextmenu", (e) => {
    if (e.target.closest(".apt-chip")) e.preventDefault();
  });

  container.addEventListener("dragstart", (e) => {
    e.preventDefault();
  });

  let activeDrag = null;
  let lastTouchEndAt = 0;

  const startDrag = (chip, cx, cy) => {
    if (!activeDrag || activeDrag.dragging) return;
    activeDrag.dragging = true;
    activeDrag.initialOrder = getOrder();
    activeDrag.lastSwapAt = 0;

    const rect = chip.getBoundingClientRect();
    activeDrag.offsetX = cx - rect.left;
    activeDrag.offsetY = cy - rect.top;

    const ghost = chip.cloneNode(true);
    ghost.classList.add("apt-chip-ghost");
    ghost.style.pointerEvents = "none";
    ghost.style.left = `${rect.left}px`;
    ghost.style.top = `${rect.top}px`;
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    document.body.appendChild(ghost);
    activeDrag.ghost = ghost;

    chip.classList.add("apt-chip-placeholder");
    document.body.classList.add("is-dragging-apt");
    try { tg?.disableVerticalSwipes?.(); } catch (_) {}
    haptic("medium");
  };

  const reorderAtPoint = (chip, cx, cy) => {
    const now = Date.now();
    if (activeDrag && now - activeDrag.lastSwapAt < 55) return;

    const chips = Array.from(container.querySelectorAll(".apt-chip"));
    if (chips.length < 2) return;

    const dragIdx = chips.indexOf(chip);
    if (dragIdx === -1) return;
    const dragRect = chip.getBoundingClientRect();

    let target = null;
    let targetRect = null;
    for (const candidate of chips) {
      if (candidate === chip) continue;
      const r = candidate.getBoundingClientRect();
      if (cx >= r.left - 5 && cx <= r.right + 5 && cy >= r.top - 5 && cy <= r.bottom + 5) {
        target = candidate;
        targetRect = r;
        break;
      }
    }

    if (target && targetRect) {
      const targetIdx = chips.indexOf(target);
      const targetCenterX = targetRect.left + targetRect.width / 2;
      const sameRow = Math.abs(targetRect.top - dragRect.top) <= targetRect.height * 0.55;

      let moved = false;
      if (sameRow) {
        if (dragIdx < targetIdx && cx > targetRect.left + targetRect.width * 0.42) {
          container.insertBefore(chip, target.nextSibling);
          moved = true;
        } else if (dragIdx > targetIdx && cx < targetRect.left + targetRect.width * 0.58) {
          container.insertBefore(chip, target);
          moved = true;
        }
      } else {
        if (cx < targetCenterX) {
          if (chip.nextSibling !== target) {
            container.insertBefore(chip, target);
            moved = true;
          }
        } else {
          if (target.nextSibling !== chip) {
            container.insertBefore(chip, target.nextSibling);
            moved = true;
          }
        }
      }
      if (moved) {
        if (activeDrag) activeDrag.lastSwapAt = now;
        haptic("light");
      }
      return;
    }

    const firstChip = chips[0];
    const lastChip = chips[chips.length - 1];
    if (firstChip && firstChip !== chip) {
      const fr = firstChip.getBoundingClientRect();
      if (cy <= fr.bottom && cx < fr.left) {
        container.insertBefore(chip, firstChip);
        if (activeDrag) activeDrag.lastSwapAt = now;
        haptic("light");
        return;
      }
    }
    if (lastChip && lastChip !== chip) {
      const lr = lastChip.getBoundingClientRect();
      if ((cy >= lr.top && cx > lr.right) || cy > lr.bottom + 4) {
        container.appendChild(chip);
        if (activeDrag) activeDrag.lastSwapAt = now;
        haptic("light");
      }
    }
  };

  const finishDrag = (commit) => {
    if (!activeDrag) return;
    const d = activeDrag;
    activeDrag = null;

    if (d.holdTimer) clearTimeout(d.holdTimer);
    if (d.cleanup) d.cleanup();

    if (!d.dragging) return;

    d.ghost?.remove();
    d.chip.classList.remove("apt-chip-placeholder");
    document.body.classList.remove("is-dragging-apt");
    if (!state.reorderMode) {
      try { tg?.enableVerticalSwipes?.(); } catch (_) {}
    }

    container.dataset.justDragged = "1";
    setTimeout(() => { delete container.dataset.justDragged; }, 140);

    if (commit) {
      const newOrder = getOrder();
      if (newOrder.join(",") !== d.initialOrder.join(",")) {
        saveApartmentOrder(newOrder, root);
      }
    }
  };

  const findTouch = (list, id) => {
    for (let i = 0; i < list.length; i++) {
      if (list[i].identifier === id) return list[i];
    }
    return null;
  };

  container.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (Date.now() - lastTouchEndAt < 500) return;
    const chip = e.target.closest(".apt-chip");
    if (!chip || !container.contains(chip)) return;

    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;

    const onMouseMove = (ev) => {
      if (!activeDrag || activeDrag.mode !== "mouse") return;
      const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (!activeDrag.dragging && dist >= (state.reorderMode ? 3 : 5)) {
        startDrag(chip, ev.clientX, ev.clientY);
      }
      if (activeDrag.dragging && activeDrag.ghost) {
        ev.preventDefault();
        activeDrag.ghost.style.left = `${ev.clientX - activeDrag.offsetX}px`;
        activeDrag.ghost.style.top = `${ev.clientY - activeDrag.offsetY}px`;
        reorderAtPoint(chip, ev.clientX, ev.clientY);
      }
    };

    const onMouseUp = () => finishDrag(true);

    activeDrag = {
      mode: "mouse",
      chip,
      dragging: false,
      ghost: null,
      holdTimer: null,
      initialOrder: [],
      offsetX: 0,
      offsetY: 0,
      lastSwapAt: 0,
      cleanup: () => {
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
        window.removeEventListener("blur", onMouseUp);
      },
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("blur", onMouseUp);
  });

  container.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    const chip = e.target.closest(".apt-chip");
    if (!chip || !container.contains(chip)) return;

    const touch = e.touches[0];
    const touchId = touch.identifier;
    const startX = touch.clientX;
    const startY = touch.clientY;

    activeDrag = {
      mode: "touch",
      touchId,
      startX,
      startY,
      lastX: startX,
      lastY: startY,
      chip,
      dragging: false,
      ghost: null,
      holdTimer: null,
      initialOrder: [],
      offsetX: 0,
      offsetY: 0,
      lastSwapAt: 0,
      cleanup: null,
    };

    if (!state.reorderMode) {
      activeDrag.holdTimer = setTimeout(() => {
        if (activeDrag && activeDrag.mode === "touch" && !activeDrag.dragging) {
          activeDrag.holdTimer = null;
          startDrag(chip, activeDrag.lastX, activeDrag.lastY);
        }
      }, 220);
    }
  }, { passive: true });

  container.addEventListener("touchmove", (e) => {
    if (!activeDrag || activeDrag.mode !== "touch") return;
    const t = findTouch(e.touches, activeDrag.touchId);
    if (!t) return;
    activeDrag.lastX = t.clientX;
    activeDrag.lastY = t.clientY;
    const dist = Math.hypot(t.clientX - activeDrag.startX, t.clientY - activeDrag.startY);

    if (!activeDrag.dragging) {
      if (state.reorderMode) {
        e.preventDefault();
        if (dist >= 4) {
          startDrag(activeDrag.chip, t.clientX, t.clientY);
        }
      } else if (dist > 10) {
        if (activeDrag.holdTimer) {
          clearTimeout(activeDrag.holdTimer);
          activeDrag.holdTimer = null;
        }
      }
    }

    if (activeDrag.dragging && activeDrag.ghost) {
      e.preventDefault();
      activeDrag.ghost.style.left = `${t.clientX - activeDrag.offsetX}px`;
      activeDrag.ghost.style.top = `${t.clientY - activeDrag.offsetY}px`;
      reorderAtPoint(activeDrag.chip, t.clientX, t.clientY);
    }
  }, { passive: false });

  container.addEventListener("touchend", (e) => {
    if (!activeDrag || activeDrag.mode !== "touch") return;
    if (!findTouch(e.changedTouches, activeDrag.touchId)) return;
    lastTouchEndAt = Date.now();
    finishDrag(true);
  });

  container.addEventListener("touchcancel", () => {
    if (!activeDrag || activeDrag.mode !== "touch") return;
    lastTouchEndAt = Date.now();
    finishDrag(false);
  });
}

function renderApartments(root) {
  const apt = state.aptDetail?.apartment;
  const tariffs = state.aptDetail?.tariffs || {};
  const initR = state.aptDetail?.initial_readings || {};
  const tenants = state.aptDetail?.tenants || [];
  const enabled = apt ? getEnabledMeters(apt) : [];

  const canReorder = state.apartments.length > 1;
  if (!canReorder) state.reorderMode = false;

  const aptListChips = state.apartments.map(a => `
    <button type="button" class="btn btn-sm apt-chip ${a.id === state.selectedAptId ? "" : "btn-secondary"}" data-apt="${a.id}">
      ${state.reorderMode ? '<span class="drag-grip">⠿</span>' : ""}${esc(propIcon(a))} ${esc(propShort(a))}${isPropertyRented(a) ? " 👤" : ""}
    </button>`).join("");

  let bodyHtml = "";
  if (apt) {
    if (state.manageSubtab === "settings") {
      const curMeta = getPropertyMeta(apt.property_type);
      bodyHtml = `
        <div class="settings-menu-stack" style="margin-top:0">
          <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-open-tariffs">
            <span>💰 Тарифы</span>
            <span class="settings-menu-arrow">›</span>
          </button>
          <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-open-housing-services">
            <span>🏢 Капремонт, вывоз мусора, УК</span>
            <span class="settings-menu-arrow">›</span>
          </button>
          <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-open-enabled-meters">
            <span id="lbl-open-enabled-meters">🚰 Имеющиеся счётчики воды и газа ${curMeta.inLocative}</span>
            <span class="settings-menu-arrow">›</span>
          </button>
          <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-meters-manage">
            <span>🔧 Управление счётчиками</span>
            <span class="settings-menu-arrow">›</span>
          </button>
          <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-open-days">
            <span>📅 Дни подачи показаний</span>
            <span class="settings-menu-arrow">›</span>
          </button>
          <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-open-notifications">
            <span>🔔 Настройка уведомлений</span>
            <span class="settings-menu-arrow">›</span>
          </button>
          <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-open-property-settings">
            <span>🏠 Настройки объекта недвижимости</span>
            <span class="settings-menu-arrow">›</span>
          </button>
        </div>
        <div class="danger-zone">
          <button class="btn btn-danger" id="btn-delete-property">🗑 Удалить объект недвижимости</button>
        </div>`;
    } else if (state.manageSubtab === "initial") {
      const enabledMeta = METER_META.filter(m => enabled.includes(m.id));
      bodyHtml = `
        <p class="small muted">Оставьте поле пустым, если начальное значение ещё не задано (укажите 0, если счётчик новый).</p>
        <div class="grid-2 mt-8">
          ${enabledMeta.map(m => `
            <div class="field">
              <label>${esc(m.label)} (${esc(m.unit)})</label>
              <input type="text" inputmode="numeric" autocomplete="off" class="int-mask" id="i-${m.id}" placeholder="Не задано" value="${initR[m.id] !== null && initR[m.id] !== undefined ? esc(formatIntSpaces(initR[m.id])) : ""}" />
            </div>
          `).join("")}
        </div>
        <div id="initial-clear-err" class="inline-error mt-8 hidden"></div>
        <button class="btn mt-8" id="btn-save-initial" disabled>💾 Сохранить начальные показания</button>
        <button type="button" class="btn btn-secondary mt-8" id="btn-open-historical-readings">📜 История показаний</button>`;
    } else {
      const initialRented = isPropertyRented(apt) || tenants.length > 0;
      const initialHasTenantSection = Boolean(apt.has_tenant || tenants.length > 0);
      const initialHasContract = hasContract(apt);
      bodyHtml = `
        <label class="rent-check">
          <input type="checkbox" id="c-rented" ${initialRented ? "checked" : ""} />
          <span>Объект сдаётся в аренду</span>
        </label>
        <div id="rent-options-wrap" class="rent-sub-options ${initialRented ? "" : "hidden"}">
          <label class="rent-check">
            <input type="checkbox" id="c-has" ${initialHasTenantSection ? "checked" : ""} />
            <span>Наниматель проживает</span>
          </label>
          <div id="rent-tenant-section" class="rent-sub-panel ${initialHasTenantSection ? "" : "hidden"}">
            ${tenants.length ? tenants.map(t => `
              <div class="table-row">
                <div><div class="bold">${esc(t.name || "—")}</div><div class="small muted">ID: ${t.telegram_id}</div></div>
                <button class="btn btn-secondary btn-sm btn-del-icon del-tenant-btn" data-tid="${t.telegram_id}" title="Удалить"><span class="del-x">❌</span></button>
              </div>`).join("") : `<p class="small muted">Нанимателей пока нет.</p>`}
            <button class="btn btn-secondary mt-8" id="btn-add-tenant">➕ Добавить нанимателя</button>
          </div>

          <label class="rent-check">
            <input type="checkbox" id="c-has-contract" ${initialHasContract ? "checked" : ""} />
            <span>Договор найма</span>
          </label>
          <div id="rent-contract-section" class="rent-sub-panel ${initialHasContract ? "" : "hidden"}">
            <div class="field"><label>🔢 Номер договора</label><input type="text" id="c-no" value="${esc(apt.agreement_no || "")}" /></div>
            <div class="grid-2">
              <div class="field">
                <label>📅 Дата начала</label>
                ${dateFieldHtml("c-start", "c-start-native", apt.agreement_date_start || "", "Выбрать дату начала")}
              </div>
              <div class="field">
                <label>📅 Дата окончания</label>
                ${dateFieldHtml("c-end", "c-end-native", apt.agreement_date_finish || "", "Выбрать дату окончания")}
              </div>
            </div>
            <div class="field">
              <label>💳 Дата ежемесячного платежа (число месяца)</label>
              <input type="number" min="1" max="31" id="c-pay-day" placeholder="Число от 1 до 31" value="${apt.rent_payment_day ?? ""}" />
            </div>
            <label class="rent-check">
              <input type="checkbox" id="c-pay-rem-en" ${apt.rent_reminder_enabled ? "checked" : ""} />
              <span>Напоминание нанимателю об оплате</span>
            </label>
            <div id="rent-pay-reminder-wrap" class="${apt.rent_reminder_enabled ? "" : "hidden"}">
              <div class="rent-reminder-options" id="c-pay-rem-modes">
                <button type="button" class="type-btn rent-reminder-mode-btn ${apt.rent_reminder_mode === "day_before" ? "active" : ""}" data-pay-mode="day_before">Напомнить за день</button>
                <button type="button" class="type-btn rent-reminder-mode-btn ${apt.rent_reminder_mode === "on_day" ? "active" : ""}" data-pay-mode="on_day">Напомнить в день оплаты</button>
                <button type="button" class="type-btn rent-reminder-mode-btn ${apt.rent_reminder_mode === "after_days" ? "active" : ""}" data-pay-mode="after_days">Установить день напоминания об оплате</button>
              </div>
              <div id="rent-pay-after-wrap" class="wheel-select-wrap ${apt.rent_reminder_mode === "after_days" ? "" : "hidden"}">
                <label for="c-pay-after-days">Спустя сколько дней после даты платежа напомнить</label>
                <select id="c-pay-after-days" class="wheel-select">
                  ${Array.from({ length: 20 }, (_, i) => i + 1).map(d => `<option value="${d}" ${(apt.rent_reminder_days_after || 1) === d ? "selected" : ""}>${fmtDaysRu(d)}</option>`).join("")}
                </select>
                <div class="small muted mt-8">Уведомление придёт нанимателю и владельцу объекта в ${esc(getActiveNotificationSchedule().fullStr)}.</div>
              </div>
            </div>
            <div class="grid-2 mt-8">
              <button class="btn" id="btn-save-contract" disabled>💾 Сохранить договор</button>
              <button class="btn btn-danger" id="btn-del-contract" ${initialHasContract ? "" : "disabled"}>🗑 Удалить договор</button>
            </div>
          </div>

          <button class="btn mt-8 hidden" id="btn-save-rent-status">💾 Сохранить</button>
        </div>`;
    }
  }

  root.innerHTML = `
    <div class="card">
      <div class="row-between">
        <h2>🌆 Недвижимость</h2>
        <div class="row-nowrap">
          ${canReorder ? `<button type="button" class="btn btn-sm ${state.reorderMode ? "" : "btn-secondary"}" id="btn-toggle-reorder" title="Изменить порядок объектов">${state.reorderMode ? "✓ Готово" : "⇅"}</button>` : ""}
          <button type="button" class="btn btn-sm" id="btn-new-apt">➕ Добавить</button>
        </div>
      </div>
      <div id="apt-chips-list" class="apt-chips-list mt-8 ${state.reorderMode ? "reorder-mode" : ""}">${aptListChips || '<span class="muted small">Пока нет объектов недвижимости</span>'}</div>
      ${canReorder && state.reorderMode ? `
        <div class="reorder-controls">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-move-left" style="flex:1" ${state.apartments.findIndex(a => a.id === state.selectedAptId) <= 0 ? "disabled" : ""}>◀ Влево</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-move-right" style="flex:1" ${state.apartments.findIndex(a => a.id === state.selectedAptId) >= state.apartments.length - 1 ? "disabled" : ""}>Вправо ▶</button>
        </div>` : ""}
      ${canReorder ? `<div class="reorder-hint">${state.reorderMode ? "Перетаскивайте объекты или двигайте выбранный кнопками ◀ ▶" : "Зажмите и перетащите объект или нажмите ⇅"}</div>` : ""}
    </div>
    ${apt ? `
      <div class="card">
        <h3>${esc(propIcon(apt))} ${esc(propTitle(apt))}</h3>
        <div class="subtabs">
          <button class="subtab ${state.manageSubtab === "settings" ? "active" : ""}" data-m="settings"><span>⚙️ Настройки</span></button>
          <button class="subtab ${state.manageSubtab === "initial" ? "active" : ""}" data-m="initial"><span>📏 Начальные<br>показания</span></button>
          <button class="subtab ${state.manageSubtab === "contract" ? "active" : ""}" data-m="contract"><span>📋 Аренда${isPropertyRented(apt) ? " ✅" : ""}</span></button>
        </div>
        ${bodyHtml}
      </div>` : ""}
  `;

  document.getElementById("btn-toggle-reorder")?.addEventListener("click", () => {
    haptic("light");
    state.reorderMode = !state.reorderMode;
    try {
      if (state.reorderMode) tg?.disableVerticalSwipes?.();
      else tg?.enableVerticalSwipes?.();
    } catch (_) {}
    renderApartments(root);
  });

  const chipsContainer = document.getElementById("apt-chips-list");
  if (canReorder && chipsContainer) {
    initPropertyDragAndDrop(chipsContainer, root);
  }

  document.getElementById("btn-move-left")?.addEventListener("click", () => moveSelectedApartment(-1, root));
  document.getElementById("btn-move-right")?.addEventListener("click", () => moveSelectedApartment(1, root));

  root.querySelectorAll("[data-apt]").forEach(btn => {
    btn.onclick = () => {
      if (chipsContainer?.dataset.justDragged === "1") return;
      selectApartment(Number(btn.dataset.apt));
    };
  });
  root.querySelectorAll("[data-m]").forEach(btn => {
    btn.onclick = () => { state.manageSubtab = btn.dataset.m; renderApartments(root); };
  });

  document.getElementById("btn-new-apt").onclick = openCreatePropertyModal;
  mountAiHelpButton(root, "apartments");

  if (!apt) return;

  if (state.manageSubtab === "settings") {
    document.getElementById("btn-open-property-settings")?.addEventListener("click", () => {
      openPropertySettingsModal(apt.id);
    });
    document.getElementById("btn-open-enabled-meters")?.addEventListener("click", () => {
      openEnabledMetersModal(apt.id, apt.property_type || "apartment");
    });
    document.getElementById("btn-meters-manage")?.addEventListener("click", () => openMetersModal(apt.id));
    document.getElementById("btn-open-days")?.addEventListener("click", () => openSubmissionDaysModal(apt.id));
    document.getElementById("btn-open-notifications")?.addEventListener("click", () => openNotificationSettingsModal(apt.id));
    document.getElementById("btn-open-tariffs")?.addEventListener("click", () => openTariffsModal(apt.id));
    document.getElementById("btn-open-housing-services")?.addEventListener("click", () => openHousingServicesModal(apt.id));

    document.getElementById("btn-delete-property")?.addEventListener("click", () => {
      const rCount = state.aptDetail?.readings_count ?? 0;
      const tCount = tenants.length;
      const details = [
        `показания счётчиков (${rCount} шт.)`,
        "тарифы, начальные показания и данные договора",
      ];
      const tenantsWarn = tCount > 0
        ? `<p class="small muted">Наниматели (${tCount} чел.) будут откреплены и получат уведомление в Telegram.</p>`
        : "";

      openModal("🗑 Удалить объект недвижимости?", `
        <p>Удалить <b>${esc(propIcon(apt))} ${esc(propTitle(apt))}</b>?</p>
        <p class="small muted">Будут безвозвратно удалены: ${details.join(", ")}.</p>
        ${tenantsWarn}
        <p class="small muted">Если история ещё может пригодиться, сначала сделайте выгрузку в Excel или PDF.</p>
      `, [
        {
          label: "🗑 Удалить навсегда",
          cls: "btn-danger",
          onClick: async () => {
            try {
              const res = await api(`/api/apartments/${apt.id}`, { method: "DELETE" });
              showToast(`✅ Объект «${res.deleted || propShort(apt)}» удалён`);
              state.selectedAptId = null;
              state.aptDetail = null;
              state.historyMonth = "";
              await loadBootstrap(false);
            } catch (err) {
              showToast("❌ " + err.message, "error");
              return false;
            }
          },
        },
        { label: "Отмена", cls: "btn-secondary" },
      ]);
    });
  }

  document.getElementById("btn-open-historical-readings")?.addEventListener("click", () => {
    haptic("light");
    openHistoricalReadingsModal(apt.id);
  });
  const saveInitialBtn = document.getElementById("btn-save-initial");
  if (saveInitialBtn) {
    for (const m of METER_META) {
      attachIntMask(document.getElementById(`i-${m.id}`));
    }
    const getInitialSnapshot = () => {
      const snap = {};
      for (const m of METER_META) {
        const el = document.getElementById(`i-${m.id}`);
        if (!el) continue;
        const p = parseIntSpaces(el.value);
        snap[m.id] = p.ok ? p.digits : el.value.trim();
      }
      return JSON.stringify(snap);
    };
    const initialSnap = getInitialSnapshot();
    const initErrEl = document.getElementById("initial-clear-err");
    const updateInitialDirty = () => {
      let allValid = true;
      let clearedLabel = null;
      for (const m of METER_META) {
        const el = document.getElementById(`i-${m.id}`);
        if (!el) continue;
        const p = parseIntSpaces(el.value);
        const hadSaved = initR[m.id] !== null && initR[m.id] !== undefined;
        if (hadSaved && p.empty) {
          allValid = false;
          clearedLabel = m.plain;
          break;
        }
        if (!p.empty && !p.ok) { allValid = false; break; }
      }
      if (initErrEl) {
        if (clearedLabel) {
          initErrEl.textContent = `Начальное показание для «${clearedLabel}» уже задано и не может быть очищено — укажите число.`;
          initErrEl.classList.remove("hidden");
        } else {
          initErrEl.textContent = "";
          initErrEl.classList.add("hidden");
        }
      }
      saveInitialBtn.disabled = !allValid || getInitialSnapshot() === initialSnap;
    };
    for (const m of METER_META) {
      document.getElementById(`i-${m.id}`)?.addEventListener("input", updateInitialDirty);
    }

    const doSaveInitial = async (body) => {
      saveInitialBtn.disabled = true;
      try {
        await api(`/api/apartments/${apt.id}/initial-readings`, { method: "PUT", body });
        showToast("✅ Начальные показания сохранены");
        await loadApartmentDetail(apt.id);
        renderApartments(root);
      } catch (err) {
        showToast("❌ " + err.message, "error");
        updateInitialDirty();
      }
    };

    saveInitialBtn.addEventListener("click", async () => {
      if (saveInitialBtn.disabled) return;
      const body = {};
      for (const m of METER_META) {
        const el = document.getElementById(`i-${m.id}`);
        if (!el) continue;
        const parsed = parseIntSpaces(el.value);
        if (parsed.empty) {
          if (initR[m.id] !== null && initR[m.id] !== undefined) {
            return showToast(`Начальное показание для «${m.plain}» нельзя очистить — укажите число`, "error");
          }
          continue;
        } else if (!parsed.ok) {
          return showToast(`Некорректное начальное показание для ${m.plain}: ${parsed.error}`, "error");
        } else {
          body[m.id] = parsed.value;
        }
      }
      if ((state.aptDetail?.readings_count || 0) > 0) {
        openModal("⚠️ Изменение начальных показаний", `
          <p>По объекту уже подавались показания. Изменение начальных показаний повлияет на расчёт первого периода.</p>
          <p class="small muted">Подтвердить изменение?</p>
        `, [
          { label: "Сохранить", onClick: () => doSaveInitial(body) },
          { label: "Отмена", cls: "btn-secondary" },
        ]);
        return;
      }
      await doSaveInitial(body);
    });
  }

  attachDateField("c-start", "c-start-native");
  attachDateField("c-end", "c-end-native");

  const runDeleteContract = async (unlinkTenants) => {
    try {
      await api(`/api/apartments/${apt.id}/contract?unlink_tenants=${unlinkTenants ? "true" : "false"}`, {
        method: "DELETE",
      });
      showToast(unlinkTenants ? "✅ Договор удалён, наниматели откреплены" : "✅ Договор удалён");
      await loadApartmentDetail(apt.id);
      renderApartments(root);
    } catch (err) { showToast("❌ " + err.message, "error"); return false; }
  };

  const openDeleteContractConfirm = () => {
    if (tenants.length > 0) {
      openModal("🗑 Удалить договор?", `
        <p>К объекту «${esc(propShort(apt))}» привязаны наниматели (${tenants.length} чел.).</p>
        <p class="small muted">Выберите, как поступить с доступом нанимателей к боту:</p>
      `, [
        {
          label: "Удалить только договор\n(доступ нанимателя к боту сохранится)",
          cls: "btn-secondary",
          onClick: () => runDeleteContract(false),
        },
        {
          label: "Удалить договор и открепить нанимателей",
          cls: "btn-danger",
          onClick: () => runDeleteContract(true),
        },
        { label: "Отмена", cls: "btn-secondary" },
      ], { stackActions: true });
    } else {
      openModal("🗑 Удалить договор?", `<p>Очистить данные договора для объекта «${esc(propShort(apt))}»?</p>`, [
        { label: "Удалить", cls: "btn-danger", onClick: () => runDeleteContract(false) },
        { label: "Отмена", cls: "btn-secondary" },
      ]);
    }
  };

  const cRented = document.getElementById("c-rented");
  const cHas = document.getElementById("c-has");
  const cHasContract = document.getElementById("c-has-contract");
  const rentOptionsWrap = document.getElementById("rent-options-wrap");
  const rentTenantSection = document.getElementById("rent-tenant-section");
  const rentContractSection = document.getElementById("rent-contract-section");
  const saveRentStatusBtn = document.getElementById("btn-save-rent-status");
  const saveContractBtn = document.getElementById("btn-save-contract");

  let updateContractDirty = () => {};
  const syncRentStatusSaveBtn = () => {
    if (!saveRentStatusBtn || !cHas || !cHasContract) return;
    const statusDirty = Boolean(cHas.checked) !== Boolean(apt.has_tenant);
    const showBtn = Boolean(cRented?.checked) && !cHasContract.checked && statusDirty;
    saveRentStatusBtn.classList.toggle("hidden", !showBtn);
    saveRentStatusBtn.disabled = !showBtn;
    updateContractDirty();
  };

  if (cRented) {
    const persistedRented = isPropertyRented(apt) || tenants.length > 0;
    cRented.addEventListener("change", async () => {
      haptic("light");
      if (cRented.checked) {
        rentOptionsWrap?.classList.remove("hidden");
        syncRentStatusSaveBtn();
        return;
      }
      if (!persistedRented) {
        if (cHas) cHas.checked = false;
        if (cHasContract) cHasContract.checked = false;
        rentTenantSection?.classList.add("hidden");
        rentContractSection?.classList.add("hidden");
        rentOptionsWrap?.classList.add("hidden");
        syncRentStatusSaveBtn();
        return;
      }
      // Persisted rental exists in DB: confirm before clearing
      if (hasContract(apt) || tenants.length > 0) {
        cRented.checked = true;
        const parts = [];
        if (hasContract(apt)) parts.push("данные договора найма");
        if (tenants.length > 0) parts.push(`привязанные наниматели (${tenants.length} чел.)`);
        openModal("Снять объект с аренды?", `
          <p>Для объекта «${esc(propShort(apt))}» будут удалены: ${esc(parts.join(" и "))}.</p>
          ${tenants.length > 0 ? '<p class="small muted">Наниматели будут откреплены и получат уведомление в Telegram.</p>' : ""}
        `, [
          {
            label: "Снять с аренды",
            cls: "btn-danger",
            onClick: () => runDeleteContract(true),
          },
          { label: "Отмена", cls: "btn-secondary" },
        ]);
        return;
      }
      // Only apt.has_tenant flag is set in DB (no contract, no tenants)
      try {
        await api(`/api/apartments/${apt.id}/contract`, {
          method: "PUT",
          body: {
            has_tenant: false,
            agreement_no: null,
            agreement_date_start: null,
            agreement_date_finish: null,
          },
        });
        showToast("✅ Объект снят с аренды");
        await loadApartmentDetail(apt.id);
        renderApartments(root);
      } catch (err) {
        cRented.checked = true;
        showToast("❌ " + err.message, "error");
      }
    });
  }

  if (cHas) {
    cHas.addEventListener("change", () => {
      haptic("light");
      rentTenantSection?.classList.toggle("hidden", !cHas.checked);
      syncRentStatusSaveBtn();
    });
  }

  if (cHasContract) {
    cHasContract.addEventListener("change", () => {
      haptic("light");
      if (cHasContract.checked) {
        rentContractSection?.classList.remove("hidden");
        syncRentStatusSaveBtn();
        return;
      }
      if (hasContract(apt)) {
        cHasContract.checked = true;
        openDeleteContractConfirm();
        return;
      }
      rentContractSection?.classList.add("hidden");
      syncRentStatusSaveBtn();
    });
  }

  saveRentStatusBtn?.addEventListener("click", async () => {
    saveRentStatusBtn.disabled = true;
    try {
      await api(`/api/apartments/${apt.id}/contract`, {
        method: "PUT",
        body: {
          has_tenant: Boolean(cHas?.checked),
          agreement_no: apt.agreement_no || null,
          agreement_date_start: apt.agreement_date_start ? isoToDisplayDate(apt.agreement_date_start) : null,
          agreement_date_finish: apt.agreement_date_finish ? isoToDisplayDate(apt.agreement_date_finish) : null,
        },
      });
      showToast("✅ Статус аренды сохранён");
      await loadApartmentDetail(apt.id);
      renderApartments(root);
    } catch (err) {
      showToast("❌ " + err.message, "error");
      saveRentStatusBtn.disabled = false;
    }
  });

  if (saveContractBtn) {
    const cPayDay = document.getElementById("c-pay-day");
    const cPayRemEn = document.getElementById("c-pay-rem-en");
    const payRemWrap = document.getElementById("rent-pay-reminder-wrap");
    const payAfterWrap = document.getElementById("rent-pay-after-wrap");
    const cPayAfterDays = document.getElementById("c-pay-after-days");
    let chosenPayMode = apt.rent_reminder_mode || null;

    const syncPayModeUi = () => {
      const enabledRem = Boolean(cPayRemEn?.checked);
      payRemWrap?.classList.toggle("hidden", !enabledRem);
      document.querySelectorAll("#c-pay-rem-modes [data-pay-mode]").forEach(btn => {
        btn.classList.toggle("active", enabledRem && btn.dataset.payMode === chosenPayMode);
      });
      payAfterWrap?.classList.toggle("hidden", !enabledRem || chosenPayMode !== "after_days");
    };

    const getContractSnapshot = () => {
      const remEn = Boolean(cPayRemEn?.checked);
      return JSON.stringify({
        has_tenant: Boolean(document.getElementById("c-has")?.checked),
        agreement_no: (document.getElementById("c-no")?.value || "").trim(),
        start: (document.getElementById("c-start")?.value || "").trim(),
        end: (document.getElementById("c-end")?.value || "").trim(),
        pay_day: (cPayDay?.value || "").trim(),
        rem_en: remEn,
        rem_mode: remEn ? (chosenPayMode || "") : "",
        rem_after: remEn && chosenPayMode === "after_days" ? String(cPayAfterDays?.value || "") : "",
      });
    };

    const initialContractSnap = getContractSnapshot();
    updateContractDirty = () => {
      saveContractBtn.disabled = getContractSnapshot() === initialContractSnap;
    };

    document.getElementById("c-has")?.addEventListener("change", updateContractDirty);
    document.getElementById("c-no")?.addEventListener("input", updateContractDirty);
    document.getElementById("c-start")?.addEventListener("input", updateContractDirty);
    document.getElementById("c-start")?.addEventListener("change", updateContractDirty);
    document.getElementById("c-end")?.addEventListener("input", updateContractDirty);
    document.getElementById("c-end")?.addEventListener("change", updateContractDirty);
    cPayDay?.addEventListener("input", updateContractDirty);
    cPayDay?.addEventListener("change", updateContractDirty);
    cPayAfterDays?.addEventListener("change", updateContractDirty);

    cPayRemEn?.addEventListener("change", () => {
      haptic("light");
      if (cPayRemEn.checked && !chosenPayMode) {
        chosenPayMode = "day_before";
      }
      syncPayModeUi();
      updateContractDirty();
    });

    document.querySelectorAll("#c-pay-rem-modes [data-pay-mode]").forEach(btn => {
      btn.addEventListener("click", () => {
        haptic("light");
        chosenPayMode = btn.dataset.payMode;
        syncPayModeUi();
        updateContractDirty();
      });
    });

    const performSaveContract = async (startDate, endDate, paymentPayload) => {
      saveContractBtn.disabled = true;
      try {
        await api(`/api/apartments/${apt.id}/contract`, {
          method: "PUT",
          body: {
            has_tenant: Boolean(document.getElementById("c-has")?.checked),
            agreement_no: document.getElementById("c-no").value.trim() || null,
            agreement_date_start: startDate.display,
            agreement_date_finish: endDate.display,
            ...paymentPayload,
          },
        });
        showToast("✅ Договор сохранён");
        await loadApartmentDetail(apt.id);
        renderApartments(root);
        return true;
      } catch (err) {
        showToast("❌ " + err.message, "error");
        updateContractDirty();
        return false;
      }
    };

    saveContractBtn.addEventListener("click", async () => {
      if (saveContractBtn.disabled) return;
      const startDate = parseDisplayDate(document.getElementById("c-start").value);
      if (!startDate.ok) return showToast(`❌ Дата начала: ${startDate.error}`, "error");
      const endDate = parseDisplayDate(document.getElementById("c-end").value);
      if (!endDate.ok) return showToast(`❌ Дата окончания: ${endDate.error}`, "error");
      if (startDate.iso && endDate.iso && startDate.iso > endDate.iso) {
        return showToast("❌ Дата начала договора не может быть позже даты окончания", "error");
      }

      const rawPayDay = (cPayDay?.value || "").trim();
      let payDay = null;
      if (rawPayDay !== "") {
        const parsedDay = Number(rawPayDay);
        if (!Number.isInteger(parsedDay) || parsedDay < 1 || parsedDay > 31) {
          return showToast("❌ Дата ежемесячного платежа должна быть числом от 1 до 31", "error");
        }
        payDay = parsedDay;
      }

      const remEnabled = Boolean(cPayRemEn?.checked);
      let remMode = null;
      let remDaysAfter = null;
      if (remEnabled) {
        if (payDay === null) {
          return showToast("❌ Укажите дату ежемесячного платежа, чтобы включить напоминание об оплате", "error");
        }
        if (!chosenPayMode) {
          return showToast("❌ Выберите вариант напоминания об оплате", "error");
        }
        remMode = chosenPayMode;
        if (remMode === "after_days") {
          const dVal = Number(cPayAfterDays?.value || 0);
          if (!Number.isInteger(dVal) || dVal < 1 || dVal > 20) {
            return showToast("❌ Выберите количество дней после даты оплаты (от 1 до 20)", "error");
          }
          remDaysAfter = dVal;
        }
      }

      const paymentPayload = {
        rent_payment_day: payDay,
        rent_reminder_enabled: remEnabled,
        rent_reminder_mode: remMode,
        rent_reminder_days_after: remDaysAfter,
      };

      if (startDate.iso && endDate.iso && isContractOverOneYear(startDate.iso, endDate.iso)) {
        openModal("⚠️ Срок договора больше года!", `<p>${esc(LONG_TERM_CONTRACT_WARNING)}</p>`, [
          {
            label: "💾 Сохранить",
            onClick: () => performSaveContract(startDate, endDate, paymentPayload),
          },
          { label: "Отмена", cls: "btn-secondary" },
        ]);
        return;
      }
      await performSaveContract(startDate, endDate, paymentPayload);
    });
  }

  document.getElementById("btn-del-contract")?.addEventListener("click", () => {
    if (!hasContract(apt)) return;
    openDeleteContractConfirm();
  });

  document.getElementById("btn-add-tenant")?.addEventListener("click", () => {
    openAddTenantModal(apt.id);
  });

  root.querySelectorAll(".del-tenant-btn").forEach(btn => {
    btn.onclick = () => {
      const tid = Number(btn.dataset.tid);
      openModal("Удалить нанимателя?", `<p>Отозвать доступ у ID ${tid} к объекту «${esc(propShort(apt))}»?</p>`, [
        {
          label: "Удалить", cls: "btn-danger",
          onClick: async () => {
            try {
              await api(`/api/apartments/${apt.id}/tenants/${tid}`, { method: "DELETE" });
              showToast("✅ Наниматель удалён");
              await loadApartmentDetail(apt.id);
              renderApartments(root);
            } catch (err) { showToast("❌ " + err.message, "error"); return false; }
          },
        },
        { label: "Отмена", cls: "btn-secondary" },
      ]);
    };
  });
}

function openAddTenantModal(defaultAptId = null, onSuccess = null) {
  const showAptPicker = !defaultAptId && state.apartments.length > 0;
  const aptPickerHtml = showAptPicker
    ? `
      <div class="field">
        <label>Объект недвижимости</label>
        <select id="nt-apt-id">
          ${state.apartments.map(a => `<option value="${a.id}" ${a.id === state.selectedAptId ? "selected" : ""}>${esc(propIcon(a))} ${esc(propShort(a))}</option>`).join("")}
        </select>
      </div>`
    : "";

  openModal("👤 Добавить нанимателя", `
    ${aptPickerHtml}
    <div class="field">
      <label>Telegram ID</label>
      <input type="number" id="nt-id" placeholder="Например: 123456789" />
      <div class="small muted">Telegram ID можно взять в боте <a href="https://t.me/userinfobot" target="_blank" rel="noopener" class="tg-link" data-tg-link="https://t.me/userinfobot">@userinfobot</a></div>
    </div>
    <div class="field"><label>Имя</label><input type="text" id="nt-name" placeholder="Введите имя" /></div>
    <p class="small muted">Бот сможет отправить приглашение только если наниматель ранее уже нажимал /start.</p>
  `, [
    {
      id: "modal-add-tenant",
      label: "Добавить",
      disabled: true,
      onClick: async () => {
        const targetAptId = defaultAptId || Number(document.getElementById("nt-apt-id")?.value);
        if (!targetAptId) { showToast("Выберите объект недвижимости", "error"); return false; }
        const tgId = Number(document.getElementById("nt-id").value);
        const name = document.getElementById("nt-name").value.trim();
        if (!Number.isSafeInteger(tgId) || tgId <= 0) { showToast("Введите корректный Telegram ID", "error"); return false; }
        if (!name) { showToast("Введите имя нанимателя", "error"); return false; }
        return await submitAddTenant(targetAptId, {
          telegram_id: tgId,
          name,
          force_no_contract: false,
        }, onSuccess);
      },
    },
    { label: "Отмена", cls: "btn-secondary" },
  ]);

  const addTenBtn = document.getElementById("modal-add-tenant");
  const updateAddTenReady = () => {
    if (!addTenBtn) return;
    const tgId = Number(document.getElementById("nt-id")?.value);
    const name = (document.getElementById("nt-name")?.value || "").trim();
    addTenBtn.disabled = !(Number.isSafeInteger(tgId) && tgId > 0 && name.length > 0);
  };
  document.getElementById("nt-id")?.addEventListener("input", updateAddTenReady);
  document.getElementById("nt-name")?.addEventListener("input", updateAddTenReady);
}

async function submitAddTenant(aptId, payload, onSuccess = null) {
  try {
    const res = await api(`/api/apartments/${aptId}/tenants`, { method: "POST", body: payload });
    if (res.needs_confirm) {
      setTimeout(() => {
        openModal("⚠️ Договор не заполнен", `<p>${esc(res.warning)}</p>`, [
          { label: "Добавить", onClick: () => submitAddTenant(aptId, { ...payload, force_no_contract: true }, onSuccess) },
          { label: "Отмена", cls: "btn-secondary" },
        ]);
      }, 0);
      return true;
    }
    showToast(
      res.notified
        ? "✅ Наниматель добавлен, приглашение отправлено"
        : "✅ Наниматель добавлен (попросите его нажать /start в боте)"
    );
    if (state.selectedAptId === aptId) {
      await loadApartmentDetail(aptId);
    }
    if (onSuccess) {
      await onSuccess();
    } else {
      await renderTab();
    }
    return true;
  } catch (err) {
    showToast("❌ " + err.message, "error");
    return false;
  }
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {}
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (_) {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

function openInviteMessageModal(inviteText, botUsername = "") {
  const cleanUser = String(botUsername || state.appInfo?.bot_username || "TG_Utility_Meter_bot").replace(/^@+/, "");
  const botHandle = `@${cleanUser}`;
  const botUrl = `https://t.me/${cleanUser}`;
  const escaped = esc(inviteText);
  const clickableHtml = escaped.replace(
    botHandle,
    `<a href="${botUrl}" target="_blank" rel="noopener" class="tg-link" data-tg-link="${botUrl}">${botHandle}</a>`
  );

  openModal("📨 Приглашение новому владельцу", `
    <p>Скопируйте текст ниже и перешлите в Телеграм тому, кого вы только что добавили как владельца в новую семью</p>
    <div class="invite-copy-box" id="invite-copy-box">${clickableHtml}</div>
  `, [
    {
      label: "📋 Скопировать текст",
      onClick: async () => {
        const ok = await copyTextToClipboard(inviteText);
        if (ok) {
          showToast("✅ Текст приглашения скопирован");
        } else {
          showToast("Выделите и скопируйте текст вручную", "info");
        }
        return false;
      },
    },
    { label: "Закрыть", cls: "btn-secondary" },
  ]);
}

function openInviteFamilyModal(onSuccess = null) {
  openModal("➕ Новая семья", `
    <div class="field">
      <label>Название новой семьи</label>
      <input type="text" id="inv-fam-name" maxlength="120" placeholder="Например: Семья Ивановых" />
    </div>
    <div class="field">
      <label>Telegram ID нового владельца</label>
      <input type="number" id="inv-owner-id" placeholder="Например: 123456789" />
      <div class="small muted">Telegram ID можно взять в боте <a href="https://t.me/userinfobot" target="_blank" rel="noopener" class="tg-link" data-tg-link="https://t.me/userinfobot">@userinfobot</a></div>
    </div>
    <div class="field">
      <label>Имя нового владельца</label>
      <input type="text" id="inv-owner-name" maxlength="120" placeholder="Введите имя" />
    </div>
    <p class="small muted">Новая семья полностью изолирована: после создания у вас не будет доступа к ней и её владельцам.</p>
  `, [
    {
      id: "modal-invite-family",
      label: "Создать",
      disabled: true,
      onClick: async () => {
        const familyName = (document.getElementById("inv-fam-name")?.value || "").trim();
        const tgId = Number(document.getElementById("inv-owner-id")?.value);
        const ownerName = (document.getElementById("inv-owner-name")?.value || "").trim();
        if (!familyName) { showToast("Введите название новой семьи", "error"); return false; }
        if (!Number.isSafeInteger(tgId) || tgId <= 0) { showToast("Введите корректный Telegram ID", "error"); return false; }
        if (!ownerName) { showToast("Введите имя нового владельца", "error"); return false; }
        try {
          const res = await api("/api/families/invite", {
            method: "POST",
            body: {
              family_name: familyName,
              owner_telegram_id: tgId,
              owner_name: ownerName,
            },
          });
          showToast("✅ Новая семья и владелец созданы");
          if (onSuccess) await onSuccess();
          setTimeout(() => {
            openInviteMessageModal(res.invite_text, res.bot_username);
          }, 0);
          return true;
        } catch (err) {
          showToast("❌ " + err.message, "error");
          return false;
        }
      },
    },
    { label: "Отмена", cls: "btn-secondary" },
  ]);

  const submitBtn = document.getElementById("modal-invite-family");
  const updateReady = () => {
    if (!submitBtn) return;
    const famName = (document.getElementById("inv-fam-name")?.value || "").trim();
    const tgId = Number(document.getElementById("inv-owner-id")?.value);
    const ownName = (document.getElementById("inv-owner-name")?.value || "").trim();
    submitBtn.disabled = !(famName.length > 0 && Number.isSafeInteger(tgId) && tgId > 0 && ownName.length > 0);
  };
  document.getElementById("inv-fam-name")?.addEventListener("input", updateReady);
  document.getElementById("inv-owner-id")?.addEventListener("input", updateReady);
  document.getElementById("inv-owner-name")?.addEventListener("input", updateReady);
}

// ── People (Люди — семьи + наниматели, MEDIUM-12 race-protected) ──────
async function renderFamilies(root, renderSeq = state.tabRenderSeq) {
  const data = await api("/api/families");
  if (renderSeq !== state.tabRenderSeq || state.activeTab !== "families") return;

  const tenants = Array.isArray(data.tenants) ? data.tenants : [];
  const tenantsCardHtml = tenants.length
    ? `
      <div class="card">
        <div class="row-between">
          <h3>👤 Наниматели</h3>
          <span class="pill">${tenants.length}</span>
        </div>
        <div class="mt-8">
          ${tenants.map(t => {
            const aptsInfo = (t.apartments || []).map(a => {
              const term = a.agreement_date_finish ? `до ${fmtDate(a.agreement_date_finish)}` : "бессрочно";
              return `${esc(a.display_name)} (${term})`;
            }).join(", ");
            const firstAptId = t.apartments?.[0]?.id || "";
            return `
              <div class="table-row">
                <div>
                  <div class="bold">${esc(t.name || "—")}</div>
                  <div class="small muted">ID: ${t.telegram_id}</div>
                  <div class="small muted">🏠 ${aptsInfo}</div>
                </div>
                <div class="row-nowrap">
                  <button class="btn btn-secondary btn-sm edit-tenant-people-btn" data-tid="${t.telegram_id}" data-tname="${esc(t.name || "")}" title="Редактировать">✏️</button>
                  <button class="btn btn-secondary btn-sm btn-del-icon del-tenant-people-btn" data-tid="${t.telegram_id}" data-tname="${esc(t.name || t.telegram_id)}" data-first-apt="${firstAptId}" title="Удалить"><span class="del-x">❌</span></button>
                </div>
              </div>`;
          }).join("")}
        </div>
        ${state.apartments.length ? `
          <div class="row-gap mt-12">
            <button class="btn btn-secondary btn-sm" id="btn-people-add-tenant">👤 + Наниматель</button>
          </div>` : ""}
      </div>`
    : "";

  root.innerHTML = `
    <div class="card"><div class="row-between"><h2>👨‍👩‍👧‍👦 Люди</h2><div class="row-nowrap">${data.can_create ? `<button class="btn btn-sm" id="btn-new-fam">➕ Создать семью</button><button class="btn btn-secondary btn-sm" id="btn-invite-family" title="Создать новую семью и пригласить владельца">🤝 Пригласить</button>` : (data.can_invite_family ? `<button class="btn btn-sm" id="btn-invite-family">➕ Создать семью</button>` : "")}</div></div></div>
    ${data.families.map(f => `
      <div class="card">
        <div class="row-between"><h3>${esc(f.name)}</h3><span class="pill">🌆 ${f.apartments_count}</span></div>
        <div class="mt-8">
          ${f.owners.length ? f.owners.map(o => `
            <div class="table-row">
              <div>
                <div class="bold">${esc(o.name || "—")}${o.is_admin ? ' <span class="pill">Админ</span>' : ""}</div>
                <div class="small muted">ID: ${o.telegram_id}</div>
              </div>
              <div class="row-nowrap">
                ${(!o.is_admin || state.user.role === "admin") ? `
                  <button class="btn btn-secondary btn-sm edit-owner-btn" data-fid="${f.id}" data-oid="${o.telegram_id}" data-oname="${esc(o.name || "")}" title="Редактировать">✏️</button>
                  <button class="btn btn-secondary btn-sm btn-del-icon del-owner-btn" data-fid="${f.id}" data-oid="${o.telegram_id}" data-oname="${esc(o.name || o.telegram_id)}" data-fname="${esc(f.name)}" data-owners-count="${f.owners.filter(x => !x.is_admin).length}" title="Удалить"><span class="del-x">❌</span></button>
                ` : ""}
              </div>
            </div>`).join("") : `<p class="small muted">Владельцев нет.</p>`}
        </div>
        <div class="row-gap mt-12">
          <button class="btn btn-secondary btn-sm add-owner-btn" data-fid="${f.id}">🔑 + Владелец</button>
          <button class="btn btn-secondary btn-sm ren-fam-btn" data-fid="${f.id}" data-name="${esc(f.name)}">✏️ Имя семьи</button>
          ${data.can_create ? `<button class="btn btn-secondary btn-sm btn-del-icon del-fam-btn" data-fid="${f.id}" data-name="${esc(f.name)}" title="Удалить семью"><span class="del-x">❌</span></button>` : ""}
        </div>
      </div>`).join("")}
    ${tenantsCardHtml}
  `;

  document.getElementById("btn-new-fam")?.addEventListener("click", () => {
    openModal("➕ Новая семья", `<div class="field"><label>Название</label><input type="text" id="nf-name" placeholder="Например: Семья Ивановых" /></div>`, [
      {
        id: "modal-create-fam",
        label: "Создать",
        disabled: true,
        onClick: async () => {
          const name = document.getElementById("nf-name").value.trim();
          if (!name) { showToast("Введите название семьи", "error"); return false; }
          try {
            await api("/api/families", { method: "POST", body: { name } });
            showToast("✅ Семья создана");
            await renderFamilies(root, state.tabRenderSeq);
          } catch (err) { showToast("❌ " + err.message, "error"); return false; }
        },
      },
      { label: "Отмена", cls: "btn-secondary" },
    ]);
    const nfInput = document.getElementById("nf-name");
    const createFamBtn = document.getElementById("modal-create-fam");
    nfInput?.addEventListener("input", () => {
      if (createFamBtn) createFamBtn.disabled = !nfInput.value.trim();
    });
  });

  document.getElementById("btn-invite-family")?.addEventListener("click", () => {
    haptic("light");
    openInviteFamilyModal(
      data.can_create ? () => renderFamilies(root, state.tabRenderSeq) : null
    );
  });

  root.querySelectorAll(".ren-fam-btn").forEach(btn => {
    btn.onclick = () => {
      const initialFamName = String(btn.dataset.name || "").trim();
      openModal("✏️ Переименовать семью", `<div class="field"><label>Название семьи</label><input type="text" id="rf-name" value="${esc(btn.dataset.name)}" /></div>`, [
        {
          id: "modal-save-fam-name",
          label: "Сохранить",
          disabled: true,
          onClick: async () => {
            const name = document.getElementById("rf-name").value.trim();
            if (!name) { showToast("Название не может быть пустым", "error"); return false; }
            try {
              await api(`/api/families/${btn.dataset.fid}`, { method: "PUT", body: { name } });
              showToast("✅ Переименовано");
              await renderFamilies(root, state.tabRenderSeq);
            } catch (err) { showToast("❌ " + err.message, "error"); return false; }
          },
        },
        { label: "Отмена", cls: "btn-secondary" },
      ]);
      const rfInput = document.getElementById("rf-name");
      const saveBtn = document.getElementById("modal-save-fam-name");
      rfInput?.addEventListener("input", () => {
        const v = rfInput.value.trim();
        if (saveBtn) saveBtn.disabled = !v || v === initialFamName;
      });
    };
  });

  root.querySelectorAll(".add-owner-btn").forEach(btn => {
    btn.onclick = () => {
      openModal("🔑 Добавить владельца", `
        <div class="field">
          <label>Telegram ID</label>
          <input type="number" id="no-id" placeholder="Например: 123456789" />
          <div class="small muted">Telegram ID можно взять в боте <a href="https://t.me/userinfobot" target="_blank" rel="noopener" class="tg-link" data-tg-link="https://t.me/userinfobot">@userinfobot</a></div>
        </div>
        <div class="field"><label>Имя</label><input type="text" id="no-name" placeholder="Введите имя" /></div>
      `, [
        {
          id: "modal-add-owner",
          label: "Добавить",
          disabled: true,
          onClick: async () => {
            const tgId = Number(document.getElementById("no-id").value);
            const name = document.getElementById("no-name").value.trim();
            if (!Number.isSafeInteger(tgId) || tgId <= 0) { showToast("Введите корректный Telegram ID", "error"); return false; }
            if (!name) { showToast("Введите имя владельца", "error"); return false; }
            try {
              await api(`/api/families/${btn.dataset.fid}/owners`, {
                method: "POST",
                body: { telegram_id: tgId, name },
              });
              showToast("✅ Владелец добавлен");
              await renderFamilies(root, state.tabRenderSeq);
            } catch (err) { showToast("❌ " + err.message, "error"); return false; }
          },
        },
        { label: "Отмена", cls: "btn-secondary" },
      ]);
      const addOwnerBtn = document.getElementById("modal-add-owner");
      const updateAddOwnerReady = () => {
        if (!addOwnerBtn) return;
        const tgId = Number(document.getElementById("no-id")?.value);
        const name = (document.getElementById("no-name")?.value || "").trim();
        addOwnerBtn.disabled = !(Number.isSafeInteger(tgId) && tgId > 0 && name.length > 0);
      };
      document.getElementById("no-id")?.addEventListener("input", updateAddOwnerReady);
      document.getElementById("no-name")?.addEventListener("input", updateAddOwnerReady);
    };
  });

  root.querySelectorAll(".edit-owner-btn").forEach(btn => {
    btn.onclick = () => {
      const initialOwnerName = String(btn.dataset.oname || "").trim();
      openModal("✏️ Редактировать члена семьи", `
        <div class="field">
          <label>Имя</label>
          <input type="text" id="eo-name" maxlength="120" value="${esc(btn.dataset.oname)}" placeholder="Введите имя" />
        </div>
      `, [
        {
          id: "modal-save-owner",
          label: "Сохранить",
          disabled: true,
          onClick: async () => {
            const name = document.getElementById("eo-name").value.trim();
            if (!name) { showToast("Имя не может быть пустым", "error"); return false; }
            try {
              await api(`/api/families/${btn.dataset.fid}/owners/${btn.dataset.oid}`, {
                method: "PUT",
                body: { name },
              });
              if (state.user && Number(btn.dataset.oid) === state.user.telegram_id) {
                state.user.name = name;
                updateUserBadge();
              }
              showToast("✅ Данные члена семьи обновлены");
              await renderFamilies(root, state.tabRenderSeq);
            } catch (err) { showToast("❌ " + err.message, "error"); return false; }
          },
        },
        { label: "Отмена", cls: "btn-secondary" },
      ]);
      const nameEl = document.getElementById("eo-name");
      const saveBtn = document.getElementById("modal-save-owner");
      const updateOwnerDirty = () => {
        const curName = (nameEl?.value || "").trim();
        if (saveBtn) saveBtn.disabled = !curName || curName === initialOwnerName;
      };
      nameEl?.addEventListener("input", updateOwnerDirty);
    };
  });

  root.querySelectorAll(".del-owner-btn").forEach(btn => {
    btn.onclick = () => {
      const targetOid = Number(btn.dataset.oid);
      const isSelf = state.user && targetOid === state.user.telegram_id && state.user.role !== "admin";
      const isLastOwner = Number(btn.dataset.ownersCount || "0") <= 1;
      const modalTitle = isSelf ? "Удалить свой доступ?" : "Удалить владельца?";
      const modalBody = isSelf
        ? (isLastOwner
            ? `<p>Вы — последний владелец в семье <b>«${esc(btn.dataset.fname || "")}»</b>.</p><p class="small muted">После удаления ваш доступ к боту и уведомлениям будет полностью прекращён.</p>`
            : `<p>Удалить себя (<b>${esc(btn.dataset.oname)}</b>) из семьи <b>«${esc(btn.dataset.fname || "")}»</b>?</p><p class="small muted">Ваш доступ к боту будет прекращён.</p>`)
        : `<p>Удалить владельца <b>${esc(btn.dataset.oname)}</b> (ID ${btn.dataset.oid})?</p>`;
      const confirmLabel = isSelf ? "Удалить себя" : "Удалить";

      openModal(modalTitle, modalBody, [
        {
          label: confirmLabel, cls: "btn-danger",
          onClick: async () => {
            try {
              const res = await api(`/api/families/${btn.dataset.fid}/owners/${btn.dataset.oid}`, { method: "DELETE" });
              if (res.self_deleted && state.user.role !== "admin") {
                showToast("✅ Ваш профиль удалён");
                await loadBootstrap(true);
                return;
              }
              showToast("✅ Владелец удалён");
              await renderFamilies(root, state.tabRenderSeq);
            } catch (err) { showToast("❌ " + err.message, "error"); return false; }
          },
        },
        { label: "Отмена", cls: "btn-secondary" },
      ]);
    };
  });

  root.querySelectorAll(".del-fam-btn").forEach(btn => {
    btn.onclick = () => {
      openModal("🗑 Удалить семью?", `<p>Удалить «${esc(btn.dataset.name)}» вместе со всеми объектами недвижимости, показаниями и привязанными пользователями?</p>`, [
        {
          label: "Удалить", cls: "btn-danger",
          onClick: async () => {
            try {
              await api(`/api/families/${btn.dataset.fid}`, { method: "DELETE" });
              showToast("✅ Семья удалена");
              await loadBootstrap();
            } catch (err) { showToast("❌ " + err.message, "error"); return false; }
          },
        },
        { label: "Отмена", cls: "btn-secondary" },
      ]);
    };
  });

  // Tenants section handlers in «Люди»
  document.getElementById("btn-people-add-tenant")?.addEventListener("click", () => {
    openAddTenantModal(null, () => renderFamilies(root, state.tabRenderSeq));
  });

  root.querySelectorAll(".edit-tenant-people-btn").forEach(btn => {
    btn.onclick = () => {
      const tid = Number(btn.dataset.tid);
      const initName = String(btn.dataset.tname || "").trim();
      openModal("✏️ Редактировать нанимателя", `
        <div class="field">
          <label>Имя</label>
          <input type="text" id="et-name" maxlength="120" value="${esc(btn.dataset.tname)}" placeholder="Введите имя" />
        </div>
      `, [
        {
          id: "modal-save-tenant",
          label: "Сохранить",
          disabled: true,
          onClick: async () => {
            const name = document.getElementById("et-name").value.trim();
            if (!name) { showToast("Имя не может быть пустым", "error"); return false; }
            try {
              await api(`/api/tenants/${tid}`, { method: "PUT", body: { name } });
              showToast("✅ Данные нанимателя обновлены");
              if (state.selectedAptId) await loadApartmentDetail(state.selectedAptId);
              await renderFamilies(root, state.tabRenderSeq);
            } catch (err) { showToast("❌ " + err.message, "error"); return false; }
          },
        },
        { label: "Отмена", cls: "btn-secondary" },
      ]);
      const nameEl = document.getElementById("et-name");
      const saveBtn = document.getElementById("modal-save-tenant");
      const updateDirty = () => {
        const cn = (nameEl?.value || "").trim();
        if (saveBtn) saveBtn.disabled = !cn || cn === initName;
      };
      nameEl?.addEventListener("input", updateDirty);
    };
  });

  root.querySelectorAll(".del-tenant-people-btn").forEach(btn => {
    btn.onclick = () => {
      const tid = Number(btn.dataset.tid);
      const tObj = tenants.find(x => x.telegram_id === tid);
      const linkedApts = tObj?.apartments || [];
      if (!linkedApts.length) return;

      if (linkedApts.length === 1) {
        const a = linkedApts[0];
        openModal("Удалить нанимателя?", `<p>Отозвать доступ у <b>${esc(btn.dataset.tname)}</b> (ID ${tid}) к объекту «${esc(a.display_name)}»?</p>`, [
          {
            label: "Удалить", cls: "btn-danger",
            onClick: async () => {
              try {
                await api(`/api/apartments/${a.id}/tenants/${tid}`, { method: "DELETE" });
                showToast("✅ Наниматель удалён");
                if (state.selectedAptId === a.id) await loadApartmentDetail(a.id);
                await renderFamilies(root, state.tabRenderSeq);
              } catch (err) { showToast("❌ " + err.message, "error"); return false; }
            },
          },
          { label: "Отмена", cls: "btn-secondary" },
        ]);
      } else {
        openModal("Открепить нанимателя", `
          <p>Наниматель <b>${esc(btn.dataset.tname)}</b> привязан к нескольким объектам. Выберите объект:</p>
          <div class="field mt-8">
            <select id="del-t-apt-sel">
              ${linkedApts.map(a => `<option value="${a.id}">${esc(a.display_name)}</option>`).join("")}
            </select>
          </div>
        `, [
          {
            label: "Открепить", cls: "btn-danger",
            onClick: async () => {
              const aid = Number(document.getElementById("del-t-apt-sel").value);
              try {
                await api(`/api/apartments/${aid}/tenants/${tid}`, { method: "DELETE" });
                showToast("✅ Наниматель откреплён");
                if (state.selectedAptId === aid) await loadApartmentDetail(aid);
                await renderFamilies(root, state.tabRenderSeq);
              } catch (err) { showToast("❌ " + err.message, "error"); return false; }
            },
          },
          { label: "Отмена", cls: "btn-secondary" },
        ]);
      }
    };
  });
  mountAiHelpButton(root, "families");
}

// ── About App & User Guide Modals (О приложении / Как пользоваться) ───
function getAppGuideTopics() {
  const sched = getActiveNotificationSchedule();
  const notifAt = esc(sched.fullStr);
  if (state.user?.role === "tenant") {
    return [
      {
        id: "dashboard",
        title: "📊 Обзор и статистика",
        html: `
          <div class="guide-text">
            <p>На вкладке <b>«📊 Обзор»</b> отображаются расход и итоговая стоимость потреблённых ресурсов в рублях за текущий календарный месяц по вашему объекту.</p>
            <ul>
              <li><b>Переключение объектов:</b> если к вам привязано несколько объектов, переключайтесь между ними кнопками-чипами вверху или списком в шапке.</li>
              <li><b>Жёлтый значок 🟡:</b> появляется на объекте, если не сданы показания после установленного дня подачи.</li>
              <li><b>Своё имя:</b> при необходимости вы можете изменить отображаемое имя через кнопку ✏️ рядом с именем в шапке.</li>
              <li><b>📈 Статистика:</b> кнопка на вкладке «Обзор» открывает помесячную сводку по выбранному месяцу (в единицах измерения или в рублях), а кнопка <b>«📊 Сравнить с предыдущим периодом»</b> позволяет сравнить месяц с тем же месяцем прошлого года и посмотреть динамику по каждому ресурсу «За год» (Январь–Декабрь) или «Все данные».</li>
            </ul>
          </div>`,
      },
      {
        id: "submit",
        title: "💧 Подача показаний",
        html: `
          <div class="guide-text">
            <p>На вкладке <b>«💧 Подать»</b> показания вводятся целыми числами по группам (Водомеры, Электричество, Газ) — можно подавать как все счётчики сразу, так и по отдельности.</p>
            <ul>
              <li><b>Предрасчёт:</b> при вводе сразу виден расход за месяц и ориентировочная стоимость.</li>
              <li><b>Повторная подача в том же месяце:</b> при увеличении значения бот запросит подтверждение, чтобы исключить случайные дубли.</li>
              <li><b>Защита от опечатки:</b> если новое значение меньше ранее переданного, ввод блокируется. При ошибочно введённых данных или замене счётчика обратитесь к владельцу объекта.</li>
              <li><b>Напоминания:</b> в установленные дни подачи показаний (и оплаты по договору, если настроено) бот присылает напоминания в Telegram в ${notifAt}.<div class="incomplete-banner"><b>¡ Важно !</b> Показания не передаются в управляющую компанию или в компанию-поставщик энергетических ресурсов! Передаваемое значение несёт исключительно информативную смысловую нагрузку! Обязанность по передаче показаний в управляющую компанию или в компанию-поставщик энергетических ресурсов лежит на Владельце или Нанимателе!</div></li>
            </ul>
          </div>`,
      },
      {
        id: "photo",
        title: "📷 Отправка фото счётчиков",
        html: `
          <div class="guide-text">
            <p>На вкладке <b>«📷 Фото»</b> (или напрямую в чат бота) можно отправить фотографию показаний счётчиков с комментарием:</p>
            <ul>
              <li><b>Мгновенная пересылка:</b> фотография отправляется владельцу объекта в Telegram без хранения файлов на сервере.</li>
              <li><b>Поддерживаемые форматы:</b> JPEG, PNG, WebP и GIF размером до 10 МБ.</li>
            </ul>
          </div>`,
      },
      {
        id: "ai_assistant",
        title: "🤖 AI-ассистент по приложению",
        html: `
          <div class="guide-text">
            <p>Внизу каждого раздела приложения есть кнопка <b>«🤖 Спросить ИИ о работе приложения»</b> — встроенный помощник отвечает на вопросы по работе с ботом:</p>
            <ul>
              <li>Нажмите кнопку, напишите вопрос и нажмите <b>«Спросить AI ассистента»</b> — можно задавать уточняющие вопросы в рамках текущего диалога.</li>
              <li>Ассистент учитывает текущий экран и подсказывает пошаговые действия по обзору, статистике, подаче показаний и отправке фото счётчиков.</li>
              <li>Кнопка <b>«Очистить»</b> сбрасывает историю переписки в окне помощника.</li>
              <li>Помощник опирается только на базу знаний приложения и не имеет доступа к вашим личным показаниям, договорам или суммам.</li>
            </ul>
          </div>`,
      },
    ];
  }
  return [
  {
    id: "dashboard",
    title: "📊 Обзор и расчёт начислений",
    html: `
      <div class="guide-text">
        <p>На вкладке <b>«📊 Обзор»</b> отображается расчёт за текущий календарный месяц по выбранному объекту: расход, действующие тарифы и итоговая сумма в рублях.</p>
        <ul>
          <li><b>Переключение объектов:</b> используйте кнопки-чипы вверху или выпадающий список в шапке.</li>
          <li><b>Жёлтый значок 🟡:</b> появляется на объекте, если хотя бы один подключённый счётчик не сдан после установленного дня подачи.</li>
          <li><b>Водоотведение и полив:</b> для квартир водоотведение считается как ХВС + ГВС; для дома с поливом после ХВС — как ХВС (+ ГВС) минус Полив, а при параллельном подключении полив считается по отдельному тарифу.</li>
          <li><b>📈 Статистика:</b> кнопка на вкладке «Обзор» открывает помесячную сводку по выбранному объекту и месяцу (в единицах измерения или в рублях), а кнопка <b>«📊 Сравнить с предыдущим периодом»</b> позволяет сравнить месяц с тем же месяцем прошлого года и посмотреть динамику по каждому ресурсу «За год» (Январь–Декабрь) или «Все данные».</li>
        </ul>
      </div>`,
  },
  {
    id: "submit",
    title: "💧 Подача и корректировка показаний",
    html: `
      <div class="guide-text">
        <p>На вкладке <b>«💧 Подать»</b> показания вводятся по группам (Водомеры, Электричество, Газ) — можно подавать как все счётчики сразу, так и по отдельности.</p>
        <ul>
          <li><b>Предрасчёт:</b> при вводе сразу виден расход за месяц и ориентировочная стоимость.</li>
          <li><b>Повторная подача в том же месяце:</b> при увеличении значения бот запросит подтверждение, чтобы исключить случайные дубли.</li>
          <li><b>Значение меньше зафиксированного:</b> нанимателю ввод блокируется; владелец может подтвердить корректировку ошибочного ввода кнопкой «Сохранить» либо сразу перейти к оформлению замены счётчика.</li>
          <li><b>Исправление в истории:</b> владелец может отредактировать любую сохранённую запись в разделе «📜 История» (кнопка ✏️).</li>
        </ul>
      </div>`,
  },
  {
    id: "property",
    title: "🌆 Настройка недвижимости и тарифов",
    html: `
      <div class="guide-text">
        <p>В разделе <b>«🌆 Недвижимость»</b> можно добавлять квартиры, дома и дачи, менять их порядок перетаскиванием (или кнопкой ⇅) и настраивать каждый объект:</p>
        <ul>
          <li><b>🏠 Настройки объекта недвижимости:</b> смена типа недвижимости и адреса/номера.</li>
          <li><b>🚰 Имеющиеся счётчики:</b> выбор подключённых счётчиков воды, газа, полива и режима электричества (один тариф Т или Т1/Т2/Т3).</li>
          <li><b>📏 Начальные показания и 📜 История показаний:</b> базовые значения счётчиков для первого расчёта, а также кнопка «📜 История показаний» для внесения показаний счётчиков и архива стоимости нефиксированных услуг («Капремонт», «Вывоз мусора», «Управляющая компания», «Теплофикация») за любой прошлый месяц и год (окно остаётся открытым после сохранения для быстрого ввода нескольких месяцев).</li>
          <li><b>📅 Дни подачи показаний:</b> числа месяца (1–31), когда бот в ${notifAt} напомнит владельцам и нанимателям о необходимости зафиксировать показания.<div class="incomplete-banner"><b>¡ Важно !</b> Показания не передаются в управляющую компанию или в компанию-поставщик энергетических ресурсов! Передаваемое значение несёт исключительно информативную смысловую нагрузку! Обязанность по передаче показаний в управляющую компанию или в компанию-поставщик энергетических ресурсов лежит на Владельце или Нанимателе!</div></li>
          <li><b>🔔 Настройка уведомлений:</b> выбор часового пояса (с названием города) и удобного времени получения ежедневных напоминаний для семьи.</li>
          <li><b>💰 Тарифы и 📋 История тарифов:</b> при вводе тарифа указывается месяц и год начала его действия (прежний тариф автоматически сохраняется в истории); в «Истории тарифов» отображаются периоды действия, можно добавить тариф за прошлый период, а по кнопке <b>«✏️ Редактировать архивный тариф»</b> — изменить или удалить любую запись тарифа.</li>
          <li><b>🏢 Капремонт, вывоз мусора, УК:</b> включение нужных услуг (Капремонт, Вывоз мусора, Управляющая компания, Теплофикация), выбор даты начала действия, суммы (округляются до целых рублей) и режима «Фиксированный тариф» (начисляется автоматически каждый месяц; история ставок хранится в «📋 Истории тарифов») или нефиксированного режима (ручная подача в «💧 Подать», а архив за прошлые месяцы — в «📏 Начальные показания → 📜 История показаний»).</li>
        </ul>
      </div>`,
  },
  {
    id: "meters",
    title: "🔧 Поверка и замена счётчиков",
    html: `
      <div class="guide-text">
        <p>Откройте <b>«🌆 Недвижимость → ⚙️ Настройки → 🔧 Управление счётчиками»</b>:</p>
        <ul>
          <li><b>Номера и поверка:</b> укажите серийный номер счётчика, дату следующей поверки и выберите сроки уведомлений. В ${notifAt} бот пришлёт напоминание владельцам объекта.</li>
          <li><b>🔄 Замена счётчика:</b> выберите заменяемый счётчик, введите конечное показание старого и начальное показание нового счётчика. Бот учтёт остаток по старому счётчику и продолжит расчёт по новому без потери расхода.</li>
        </ul>
      </div>`,
  },
  {
    id: "rent",
    title: "📋 Аренда и договоры найма",
    html: `
      <div class="guide-text">
        <p>В разделе <b>«🌆 Недвижимость → 📋 Аренда»</b> отметьте чек-бокс <b>«Объект сдаётся в аренду»</b>, после чего станут доступны блоки:</p>
        <ul>
          <li><b>Наниматель проживает:</b> добавление и удаление нанимателей по Telegram ID (узнать ID можно в @userinfobot).</li>
          <li><b>Договор найма и оплата:</b> можно указать номер договора, дату начала и окончания договора, а также день ежемесячного платежа и напоминания об оплате (нанимателю и владельцу в ${notifAt}).</li>
          <li><b>Уведомления и доступ:</b> за 7 дней и в день окончания договора в ${notifAt} владельцу приходит напоминание; после окончания срока действия договора доступ нанимателя к боту автоматически закрывается. При удалении договора можно выбрать: оставить доступ нанимателю или удалить нанимателя с прекращением доступа к боту.</li>
        </ul>
      </div>`,
  },
  {
    id: "people",
    title: "👨‍👩‍👧‍👦 Люди, семьи и уведомления",
    html: `
      <div class="guide-text">
        <p>Раздел <b>«👨‍👩‍👧‍👦 Люди»</b> объединяет управление семьями (владельцами) и списком всех ваших нанимателей:</p>
        <ul>
          <li><b>Изоляция семей:</b> каждая семья видит и управляет только своими объектами недвижимости.</li>
          <li><b>Адресные уведомления:</b> сообщения о показаниях, фото, договорах и поверке приходят только владельцам внутри семьи.</li>
          <li><b>Наниматели:</b> редактирование имени, просмотр привязанных объектов и сроков договоров, добавление новых нанимателей.</li>
          <li><b>Личные имена:</b> каждый владелец может изменить своё имя (через ✏️ в шапке или в «Люди») и название своей семьи, а наниматель — своё имя. При этом владелец всегда видит то имя нанимателя, которое задал сам.</li>
        </ul>
      </div>`,
  },
  {
    id: "new_family",
    title: "➕ Создание новой семьи и владельца",
    html: `
      <div class="guide-text">
        <p>Каждый владелец может создать новую семью и пригласить в неё нового владельца:</p>
        <ul>
          <li>Откройте раздел <b>«👨‍👩‍👧‍👦 Люди»</b> и нажмите <b>«➕ Создать семью»</b>.</li>
          <li>Введите название новой семьи, имя нового владельца и его Telegram ID (узнать ID можно в боте @userinfobot).</li>
          <li>Если указанный Telegram ID уже есть в базе, бот сообщит, что такой пользователь уже зарегистрирован.</li>
          <li>После создания появится готовое приглашение — скопируйте текст и перешлите его новому владельцу в Telegram.</li>
          <li><b>Приватность:</b> созданная семья полностью изолирована — пользователь, который её создал, не имеет доступа к новой семье, её объектам и владельцам.</li>
        </ul>
      </div>`,
  },
  {
    id: "export",
    title: "📷 Фото, выгрузки и бэкапы",
    html: `
      <div class="guide-text">
        <p>Дополнительные инструменты контроля и сохранности данных:</p>
        <ul>
          <li><b>📷 Фото счётчиков:</b> отправляются через вкладку «Фото» или напрямую в чат бота и пересылаются владельцам объекта в Telegram без хранения файлов на сервере.</li>
          <li><b>📤 Выгрузка базы данных:</b> формирование отчётов в Excel и PDF по выбранному объекту или сразу по всем объектам с отправкой файла в чат.</li>
          <li><b>💾 Резервные копии БД:</b> создаются автоматически в 03:00 (только если база изменилась за сутки, хранятся до 60 дней) и вручную кнопкой «💾 Бэкап БД в чат».</li>
        </ul>
      </div>`,
  },
  {
    id: "ai_assistant",
    title: "🤖 AI-ассистент по приложению",
    html: `
      <div class="guide-text">
        <p>Внизу каждого раздела приложения есть кнопка <b>«🤖 Спросить ИИ о работе приложения»</b> — встроенный помощник за несколько секунд отвечает на вопросы по работе с ботом:</p>
        <ul>
          <li>Нажмите кнопку, напишите вопрос и нажмите <b>«Спросить AI ассистента»</b> — можно задавать уточняющие вопросы в рамках текущего диалога.</li>
          <li>Ассистент учитывает текущий экран и подсказывает пошаговые действия по показаниям, расчётам, тарифам, счётчикам, аренде, напоминаниям, фото и выгрузкам.</li>
          <li>Кнопка <b>«Очистить»</b> сбрасывает историю переписки в окне помощника.</li>
          <li>Помощник опирается только на базу знаний приложения и не имеет доступа к вашим личным показаниям, договорам или суммам.</li>
        </ul>
      </div>`,
  },
  ];
}

function buildAboutAppHtml() {
  const repoRaw = String(state.appInfo?.repository || "").trim();
  let repoHtml = "не указан";
  if (repoRaw) {
    const repoHref = /^https?:\/\//i.test(repoRaw) ? repoRaw : `https://${repoRaw}`;
    repoHtml = `<a href="${esc(repoHref)}" target="_blank" rel="noopener" class="tg-link ext-link" data-ext-link="${esc(repoHref)}">${esc(repoRaw)}</a>`;
  }

  const tgRaw = String(state.appInfo?.tg_username || "").trim();
  let tgHtml = "не указан";
  if (tgRaw) {
    let handle = tgRaw.replace(/^https?:\/\/t\.me\//i, "").replace(/^t\.me\//i, "").replace(/^@+/, "").replace(/\/+$/, "").trim();
    if (handle) {
      const tgUrl = `https://t.me/${handle}`;
      tgHtml = `<a href="${esc(tgUrl)}" target="_blank" rel="noopener" class="tg-link" data-tg-link="${esc(tgUrl)}">@${esc(handle)}</a>`;
    } else {
      tgHtml = esc(tgRaw);
    }
  }

  const verLabel = String(state.appInfo?.version_label || "").trim();
  const verHtml = verLabel
    ? `<p class="small muted mt-12">${esc(verLabel)}</p>`
    : "";

  return `
    <div class="guide-text">
      <p>Данный бот это приложение с открытым исходным кодом. Репозиторий находится по адресу ${repoHtml}.</p>
      <p>Предложения по улучшению дизайна и юзабилити (UX/UI) направлять создателю и администратору бота ${tgHtml}</p>
      ${verHtml}
    </div>`;
}

function openAboutAppModal() {
  openModal("ℹ️ О приложении", buildAboutAppHtml(), [
    { label: "Закрыть", cls: "btn-secondary" },
  ]);
}

function openGuideTopicModal(topicId) {
  const topic = getAppGuideTopics().find(t => t.id === topicId);
  if (!topic) return;
  openModal(topic.title, topic.html, [
    {
      label: "← К списку разделов",
      cls: "btn-secondary",
      onClick: () => {
        closeModal(true);
        openAppGuideModal();
        return false;
      },
    },
    { label: "Закрыть", cls: "btn-secondary" },
  ]);
}

function openAppGuideModal() {
  const bodyHtml = `
    <p class="small muted">Выберите раздел, чтобы посмотреть инструкцию по работе с функцией:</p>
    <div class="settings-menu-stack">
      ${getAppGuideTopics().map(t => `
        <button type="button" class="btn btn-secondary settings-menu-btn guide-topic-btn" data-guide-id="${t.id}">
          <span>${esc(t.title)}</span>
          <span class="settings-menu-arrow">›</span>
        </button>
      `).join("")}
    </div>`;

  openModal("📖 Как пользоваться приложением", bodyHtml, [
    { label: "Закрыть", cls: "btn-secondary" },
  ]);

  document.querySelectorAll(".guide-topic-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      haptic("light");
      const id = btn.dataset.guideId;
      closeModal(true);
      openGuideTopicModal(id);
    });
  });
}

// ── AI Assistant Modal & Section Button (Gemini Flash-Lite) ───────────
const AI_SECTION_LABELS = {
  dashboard: "📊 Обзор",
  submit: "💧 Подать",
  history: "📜 История",
  photo: "📷 Фото",
  info: "ℹ️ Информация",
  apartments: "🌆 Недвижимость",
  families: "👨‍👩‍👧‍👦 Люди",
  admin: "🔧 Управление",
};

function formatAiAnswerHtml(rawText) {
  let safe = esc(String(rawText || "").trim());
  safe = safe.replace(/\*\*([^\n*]+?)\*\*/g, "<b>$1</b>");
  safe = safe.replace(
    /(^|[\s(])@([A-Za-z0-9_]{4,32})/g,
    (_, pre, handle) => `${pre}<a href="https://t.me/${handle}" target="_blank" rel="noopener" class="tg-link" data-tg-link="https://t.me/${handle}">@${handle}</a>`
  );
  return safe.replace(/\n/g, "<br>");
}

function mountAiHelpButton(root, sectionId) {
  if (!root || !state.appInfo?.ai_enabled) return;
  root.querySelector(".ai-help-card")?.remove();
  const card = document.createElement("div");
  card.className = "card ai-help-card";
  card.innerHTML = `<button type="button" class="btn btn-secondary ai-ask-trigger-btn" id="btn-ask-ai">🤖 Спросить ИИ о работе приложения</button>`;
  root.appendChild(card);
  card.querySelector("#btn-ask-ai")?.addEventListener("click", () => {
    haptic("light");
    openAiAssistantModal(sectionId || state.activeTab || "dashboard");
  });
}

function openAiAssistantModal(sectionId = "dashboard") {
  const secLabel = AI_SECTION_LABELS[sectionId] || "Приложение";
  let aiBusy = false;

  const renderLogHtml = (pendingQuestion = null) => {
    const items = state.aiHistory.slice(-12);
    if (!items.length && !pendingQuestion) {
      return `
        <div class="ai-empty-hint">
          Задайте вопрос о работе приложения (раздел «${esc(secLabel)}» или любой другой) — ИИ ответит по базе знаний за несколько секунд.
        </div>`;
    }
    const bubbles = items.map(m =>
      m.role === "user"
        ? `<div class="ai-msg ai-msg-user">${esc(m.text).replace(/\n/g, "<br>")}</div>`
        : `<div class="ai-msg ai-msg-bot">${formatAiAnswerHtml(m.text)}</div>`
    );
    if (pendingQuestion) {
      bubbles.push(`<div class="ai-msg ai-msg-user">${esc(pendingQuestion).replace(/\n/g, "<br>")}</div>`);
      bubbles.push(`<div class="ai-msg ai-msg-bot ai-msg-loading">⏳ ИИ готовит ответ...</div>`);
    }
    return bubbles.join("");
  };

  const bodyHtml = `
    <div id="ai-chat-log" class="ai-chat-log">${renderLogHtml()}</div>
    <div class="ai-composer">
      <textarea id="ai-question-input" class="ai-textarea" maxlength="500" placeholder="Например: как настроить напоминания или заменить счётчик?"></textarea>
      <button type="button" class="btn ai-btn-compact" id="ai-send-btn" disabled>Спросить AI ассистента</button>
    </div>
  `;

  openModal("Помощник по приложению", bodyHtml, [
    {
      id: "ai-clear-btn",
      label: "Очистить",
      cls: "btn-secondary ai-btn-compact",
      disabled: !state.aiHistory.length,
      onClick: () => {
        if (aiBusy) return false;
        state.aiHistory = [];
        refreshLog();
        return false;
      },
    },
    { label: "Закрыть", cls: "btn-secondary ai-btn-compact" },
  ], { cardClass: "ai-modal-card" });

  const logEl = document.getElementById("ai-chat-log");
  const inputEl = document.getElementById("ai-question-input");
  const sendBtn = document.getElementById("ai-send-btn");
  const clearBtn = document.getElementById("ai-clear-btn");

  const syncControls = () => {
    const hasText = Boolean((inputEl?.value || "").trim());
    if (sendBtn) {
      sendBtn.disabled = aiBusy || !hasText;
      sendBtn.textContent = aiBusy ? "⏳ Жду ответ..." : "Спросить AI ассистента";
    }
    if (inputEl) inputEl.disabled = aiBusy;
    if (clearBtn) clearBtn.disabled = aiBusy || !state.aiHistory.length;
  };

  const refreshLog = (pendingQuestion = null) => {
    if (!logEl) return;
    logEl.innerHTML = renderLogHtml(pendingQuestion);
    wireTelegramLinks(logEl);
    logEl.scrollTop = logEl.scrollHeight;
    syncControls();
  };

  const sendQuestion = async () => {
    if (aiBusy) return;
    const question = (inputEl?.value || "").trim();
    if (!question) return;
    haptic("light");

    const historyToSend = state.aiHistory.slice(-12);
    aiBusy = true;
    state.modalBusy = true;
    if (inputEl) inputEl.value = "";
    refreshLog(question);

    try {
      const res = await api("/api/assistant/ask", {
        method: "POST",
        body: {
          question,
          section: sectionId,
          history: historyToSend,
        },
      });
      state.aiHistory.push({ role: "user", text: question });
      state.aiHistory.push({ role: "assistant", text: res.answer });
      if (state.aiHistory.length > 12) {
        state.aiHistory = state.aiHistory.slice(-12);
      }
      haptic("success");
    } catch (err) {
      if (inputEl && !inputEl.value) inputEl.value = question;
      showToast("❌ " + err.message, "error");
    } finally {
      aiBusy = false;
      state.modalBusy = false;
      refreshLog();
      inputEl?.focus();
    }
  };

  wireTelegramLinks(logEl);
  if (logEl) logEl.scrollTop = logEl.scrollHeight;
  inputEl?.addEventListener("input", syncControls);
  inputEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendQuestion();
    }
  });
  sendBtn?.addEventListener("click", sendQuestion);
  syncControls();
}

// ── Info (Информация для нанимателя) ──────────────────────────────────
function renderInfo(root) {
  root.innerHTML = `
    <div class="card">
      <h2>ℹ️ Информация</h2>
      <div class="settings-menu-stack">
        <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-info-about">
          <span>ℹ️ О приложении</span>
          <span class="settings-menu-arrow">›</span>
        </button>
        <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-info-help">
          <span>📖 Как пользоваться приложением</span>
          <span class="settings-menu-arrow">›</span>
        </button>
      </div>
    </div>
  `;

  document.getElementById("btn-info-about")?.addEventListener("click", () => {
    haptic("light");
    openAboutAppModal();
  });
  document.getElementById("btn-info-help")?.addEventListener("click", () => {
    haptic("light");
    openAppGuideModal();
  });
  mountAiHelpButton(root, "info");
}

// ── Management / Admin (Управление, MEDIUM-12 race-protected) ─────────
async function renderAdmin(root, renderSeq = state.tabRenderSeq) {
  const [usersRes, auditRes] = await Promise.all([api("/api/admin/users"), api("/api/admin/audit")]);
  if (renderSeq !== state.tabRenderSeq || state.activeTab !== "admin") return;

  const apt = state.aptDetail?.apartment || null;

  root.innerHTML = `
    <div class="card">
      <div class="settings-menu-stack" style="margin-top:0">
        <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-admin-about">
          <span>ℹ️ О приложении</span>
          <span class="settings-menu-arrow">›</span>
        </button>
        <button type="button" class="btn btn-secondary settings-menu-btn" id="btn-admin-help">
          <span>📖 Как пользоваться приложением</span>
          <span class="settings-menu-arrow">›</span>
        </button>
      </div>
    </div>
    <div class="card">
      <h2>🔧 Управление</h2>
      <div class="grid-2 mt-8">
        <button class="btn" id="btn-backup">💾 Бэкап БД в чат</button>
        <button class="btn btn-secondary" id="btn-go-hist">✏️ Корректировка</button>
      </div>
    </div>
    ${renderExportCardHtml(apt)}
    <div class="card">
      <h3>👥 Пользователи (${usersRes.users.length})</h3>
      ${usersRes.users.map(u => `
        <div class="table-row">
          <div><div class="bold">${esc(u.name || "—")} ${u.is_blocked ? "🚫" : ""}</div><div class="small muted">ID: ${u.telegram_id}</div></div>
          <div class="row-nowrap">
            ${state.user.role === "admin" && u.apartments_count !== undefined && u.apartments_count !== null ? `<span class="user-apt-count" title="Количество объектов недвижимости">${Number(u.apartments_count)}</span>` : ""}
            <span class="pill">${esc(ROLE_RU[u.role] || u.role)}</span>
          </div>
        </div>`).join("")}
    </div>
    <div class="card">
      <h3>📋 Журнал действий</h3>
      ${auditRes.logs.slice(0, 30).map(l => `
        <div class="table-row">
          <div><div class="small bold">${esc(l.action)} · <span class="muted">${esc(l.created_at)}</span></div><div class="small muted">ID ${l.user_telegram_id}: ${esc(l.details || "")}</div></div>
        </div>`).join("") || `<p class="muted small">Журнал пуст.</p>`}
    </div>
  `;

  document.getElementById("btn-admin-about")?.addEventListener("click", () => {
    haptic("light");
    openAboutAppModal();
  });
  document.getElementById("btn-admin-help")?.addEventListener("click", () => {
    haptic("light");
    openAppGuideModal();
  });
  document.getElementById("btn-backup").onclick = async () => {
    try {
      showToast("Создаю бэкап...");
      const res = await api("/api/admin/backup", { method: "POST" });
      showToast(
        res.scope === "family"
          ? "✅ Бэкап данных вашей семьи отправлен в чат бота!"
          : "✅ Бэкап отправлен в чат бота!"
      );
    } catch (err) { showToast("❌ " + err.message, "error"); }
  };
  document.getElementById("btn-go-hist").onclick = () => { state.activeTab = "history"; renderTab(); };
  bindExportButtons(apt);
  mountAiHelpButton(root, "admin");
}

loadBootstrap(true);
