// WannaSurf personal cabinet — Telegram Mini App. Plain JS, no build step.
// Data comes from the `cabinet` Edge Function; every request is signed by Telegram (initData).
"use strict";

const API = "https://zecyxwirqylemucxqwcn.supabase.co/functions/v1/cabinet";
const BOT = "wannasurfbot";
const tg = window.Telegram && window.Telegram.WebApp;

const state = { data: null, tab: "tour", sel: 0, team: null, teamOpen: {} };
// Screens a bot button can open directly: web_app buttons use ?screen=pay, t.me/<bot>/app?startapp=pay links use start_param.
const SCREENS = ["tour", "form", "pay", "flight", "trips", "team"];

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

async function api(method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: { "x-tg-init-data": tg.initData, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Ошибка ${r.status}`);
  return j;
}

const money = (n, cur = "EUR") =>
  new Intl.NumberFormat("ru-RU", { style: "currency", currency: cur, maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
const dLong = (iso) => (iso ? new Date(iso.slice(0, 10) + "T12:00:00").toLocaleDateString("ru-RU", { day: "numeric", month: "long" }) : "");
const dShort = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : "");
const dFull = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "—");
const year = (iso) => (iso ? iso.slice(0, 4) : "");
const daysTo = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);
function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b > 1 && b < 5) return few;
  return many;
}
function range(a, b) {
  if (!a) return "";
  if (!b) return `${dLong(a)} ${year(a)}`;
  return year(a) === year(b) ? `${dLong(a)} — ${dLong(b)} ${year(b)}` : `${dLong(a)} ${year(a)} — ${dLong(b)} ${year(b)}`;
}

const COUNTRY = { "Марокко": "MA", "Португалия": "PT", "Мадейра": "PT", "Шри-Ланка": "LK", "Бали": "ID", "ЮАР": "ZA", "Фуэртевентура": "ES", "Хорватия": "HR" };
const GRAD = {
  MA: ["#FF6A3D", "#FFB067"], PT: ["#3FA7A2", "#BFE3D9"], LK: ["#2FA37E", "#BDE6B7"], ID: ["#5DB35F", "#DDEFA4"],
  ZA: ["#E0A43A", "#F7D58B"], ES: ["#F08A4B", "#F9D38E"], HR: ["#4C8FD6", "#B8DCF7"],
};
const codeOf = (t) => t.country_code || COUNTRY[t.destination] || null;
const flag = (cc) => (cc ? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "🌊");

function haptic(kind) {
  try { tg.HapticFeedback.notificationOccurred(kind); } catch (_) { /* old clients */ }
}
function toast(text) {
  const t = h("div", { class: "toast" }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}
function openLink(url) {
  if (url.startsWith("https://t.me/")) tg.openTelegramLink(url);
  else tg.openLink(url);
}
const askManager = () => openLink(`https://t.me/${state.data.manager_username}`);

async function copyText(text, input) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    // Some Telegram webviews block the clipboard API: fall back to selecting the field.
    if (input) { input.select(); document.execCommand("copy"); }
  }
  haptic("success");
  toast("Скопировано ✓");
}
const shareLink = (link, text) =>
  openLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`);

function confirmBox(message, onYes) {
  if (tg.showConfirm && tg.isVersionAtLeast && tg.isVersionAtLeast("6.2")) tg.showConfirm(message, (ok) => ok && onYes());
  else if (window.confirm(message)) onYes();
}

// One Telegram BackButton handler at a time (form screen or an open sheet).
let backHandler = null;
function setBack(fn) {
  if (backHandler) tg.BackButton.offClick(backHandler);
  backHandler = fn;
  if (fn) { tg.BackButton.onClick(fn); tg.BackButton.show(); } else tg.BackButton.hide();
}
const formBack = () => go("tour");

/** Chip picker. `multi` keeps a list; otherwise a single value (tap again to clear). */
function chipGroup(options, value, onChange, multi) {
  let cur = multi ? [...(value || [])] : value;
  const wrap = h("div", { class: "chips wrap" });
  const draw = () => wrap.replaceChildren(...options.map(([v, label]) => {
    const on = multi ? cur.includes(v) : cur === v;
    return h("button", {
      type: "button", class: "chip" + (on ? " on" : ""),
      onclick: () => {
        cur = multi ? (on ? cur.filter((x) => x !== v) : [...cur, v]) : on ? null : v;
        try { tg.HapticFeedback.selectionChanged(); } catch (_) { /* ignore */ }
        draw();
        onChange(cur);
      },
    }, label);
  }));
  draw();
  return wrap;
}

function wave() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "wave");
  svg.setAttribute("viewBox", "0 0 400 40");
  svg.setAttribute("preserveAspectRatio", "none");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M0 22 C 70 6 130 36 210 20 S 340 6 400 18 L400 40 L0 40 Z");
  path.setAttribute("fill", "#F7F2E8");
  svg.append(path);
  return svg;
}

function hero({ tag, title, sub, pill, code, cover, dark }) {
  const [a, b] = GRAD[code] || GRAD.MA;
  const style = dark || cover ? "" : `background:linear-gradient(155deg,${a},${b})`;
  return h("header", { class: "hero" + (dark ? " dark" : "") + (cover ? " has-cover" : ""), style },
    cover && h("img", { class: "cover", src: cover, alt: "" }),
    cover && h("div", { class: "shade" }),
    h("div", { class: "inner" },
      h("p", { class: "tag" }, tag),
      code !== undefined && h("div", { class: "flag" }, flag(code)),
      h("h1", {}, title),
      sub && h("p", { class: "sub" }, sub),
      pill && h("span", { class: "pill" }, pill),
    ),
    wave(),
  );
}

const card = (props, ...kids) => h("section", { class: "card" + (props.onclick ? " tap" : ""), ...props }, ...kids);
const cardHead = (label, right) => h("div", { class: "card-head" }, h("p", { class: "label" }, label), right);

// ---------------------------------------------------------------------------
// screens
// ---------------------------------------------------------------------------

function current() {
  const ups = state.data.upcoming;
  return ups[Math.min(state.sel, ups.length - 1)];
}

function tourChips() {
  const ups = state.data.upcoming;
  if (ups.length < 2) return null;
  return h("div", { class: "chips" }, ups.map((u, i) =>
    h("button", { class: "chip" + (i === state.sel ? " on" : ""), onclick: () => { state.sel = i; render(); } },
      `${flag(codeOf(u.tour))} ${u.tour.destination} ${dShort(u.tour.departure_date)}`)));
}

function viewTour() {
  const d = state.data;
  if (!d.upcoming.length) return viewNoTour();
  const u = current(), t = u.tour, code = codeOf(t);
  const days = t.departure_date ? daysTo(d.today, t.departure_date) : null;
  const inTour = days !== null && days <= 0;
  const pill = days === null ? null : inTour ? "Ты в туре 🤙" : `🏄 через ${days} ${plural(days, "день", "дня", "дней")}`;

  return [
    hero({ tag: "Мой тур", title: t.destination, sub: [range(t.departure_date, t.return_date), t.location].filter(Boolean).join(" · "), pill, code, cover: t.cover_url }),
    tourChips(),
    h("div", { class: "section" },
      !u.form.completed_at && card({ class: "card accent" },
        cardHead("Анкета участника", h("span", { class: "badge warn" }, "Не заполнена")),
        h("p", { class: "mid" }, "Расскажи о себе — пара минут"),
        h("p", { class: "muted" }, "По анкете вожатый подготовит размещение, питание и трансфер."),
        h("button", { class: "btn coral", onclick: () => go("form") }, "📝 Заполнить анкету")),
      payCard(u, true),
      flightCard(u),
      checklistCard(u),
      t.leader && card({},
        cardHead("Вожатый"),
        h("div", { class: "row" },
          h("div", { class: "ico" }, "🤙"),
          h("div", { class: "grow" }, h("p", { class: "title" }, t.leader.name), t.leader.username && h("p", { class: "hint" }, "@" + t.leader.username)),
          t.leader.username && h("button", { class: "link", onclick: () => openLink(`https://t.me/${t.leader.username}`) }, "Написать"),
        ),
      ),
      t.group_chat_url && h("button", { class: "btn coral", onclick: () => openLink(t.group_chat_url) }, "💬 Чат группы"),
      t.program.length > 0 && card({},
        cardHead("Программа"),
        h("div", { class: "days" }, t.program.map((day, i) =>
          h("details", {}, h("summary", {}, h("span", { class: "n" }, `День ${day.day ?? i + 1}`), day.title || ""), day.text && h("p", {}, day.text)))),
      ),
      t.packing && card({}, cardHead("Что взять с собой"), h("p", { class: "pre" }, t.packing)),
      h("button", { class: "btn ghost", onclick: askManager }, "Вопрос по туру — написать менеджеру"),
    ),
  ];
}

function viewNoTour() {
  const d = state.data;
  return [
    hero({ tag: "WannaSurf", title: `Привет, ${d.user.first_name}!`, sub: "Ближайшего тура пока нет", dark: true }),
    h("div", { class: "section" },
      card({},
        h("div", { class: "empty" },
          h("div", { class: "e" }, "🌊"),
          h("p", { class: "mid" }, "Здесь появится твой следующий тур"),
          h("p", { class: "muted" }, "Даты, оплата, рейс и всё, что нужно сделать до вылета."),
        ),
        h("button", { class: "btn coral", onclick: askManager }, "Подобрать тур"),
      ),
      d.trips.length > 0 && h("button", { class: "btn ghost", onclick: () => go("trips") },
        `Мои поездки: ${d.stats.trips} ${plural(d.stats.trips, "тур", "тура", "туров")}`),
    ),
  ];
}

function payCard(u, compact) {
  const p = u.payment;
  if (!p) {
    return card({}, cardHead("Оплата"),
      h("p", { class: "muted" }, "Менеджер добавит стоимость тура и оплаты — после каждой оплаты придёт сообщение в бот."));
  }
  const total = p.price !== null ? p.price - p.discount : null;
  const pct = total ? Math.min(100, Math.round((p.paid / total) * 100)) : 0;
  const done = total !== null && p.balance === 0;
  const late = !done && p.due_date && daysTo(state.data.today, p.due_date) < 0;
  return card(compact ? { onclick: () => go("pay") } : {},
    cardHead("Оплата", done ? h("span", { class: "badge ok" }, "Оплачено") : late ? h("span", { class: "badge warn" }, "Срок прошёл")
      : compact && h("span", { class: "link" }, "Подробнее")),
    total === null
      ? h("p", { class: "big" }, `Оплачено ${money(p.paid)}`)
      : done
      ? h("p", { class: "big" }, `${money(total)} — всё 🙌`)
      : h("p", { class: "big" }, `Осталось ${money(p.balance)}`),
    total !== null && h("div", { class: "bar" }, h("i", { style: `width:${pct}%` })),
    total !== null && h("div", { class: "split" },
      h("span", {}, "Оплачено ", h("b", {}, money(p.paid)), ` из ${money(total)}`),
      !done && p.due_date && h("span", {}, "до ", h("b", {}, dFull(p.due_date)))),
  );
}

function flightLine(f) {
  if (!f) return null;
  if (f.self_transfer) return "Доберусь сам(а)";
  return [f.flight_no, f.local_at && `${dShort(f.local_at)} в ${f.local_at.slice(11, 16)}`, f.airport].filter(Boolean).join(" · ");
}

function flightCard(u) {
  const { arrival, departure } = u.flights;
  if (!arrival && !departure) {
    return card({},
      cardHead("Рейс и трансфер", h("span", { class: "badge warn" }, "Не указан")),
      h("p", { class: "mid" }, "Укажи свои рейсы — встретим в аэропорту"),
      h("button", { class: "btn coral", onclick: () => go("flight") }, "✈️ Указать рейс"));
  }
  return card({ onclick: () => go("flight") },
    cardHead("Рейс и трансфер", h("span", { class: "link" }, "Изменить")),
    h("div", { class: "row" }, h("div", { class: "ico" }, "🛬"),
      h("div", { class: "grow" }, h("p", { class: "title" }, "Прилёт"), h("p", { class: "hint" + (arrival ? "" : " warn") }, flightLine(arrival) || "не указан"))),
    h("div", { class: "row" }, h("div", { class: "ico" }, "🛫"),
      h("div", { class: "grow" }, h("p", { class: "title" }, "Вылет"), h("p", { class: "hint" + (departure ? "" : " warn") }, flightLine(departure) || "не указан"))),
  );
}

const ITEMS = {
  form: ["📝", "Анкета участника", () => "Пара минут — размещение, питание, трансфер"],
  passport: ["🛂", "Паспорт в порядке", () => "Действует ещё 6 месяцев после возвращения"],
  visa: ["📄", "Виза / ETA", (t) => `Оформить до ${dFull(addDays(t.departure_date, -90))}, если нужна по гражданству`],
  tickets: ["🎫", "Билеты куплены", (t) => `Лучше купить до ${dFull(addDays(t.departure_date, -60))}`],
  insurance: ["🩺", "Страховка оформлена", (t) => `До ${dFull(addDays(t.departure_date, -30))}, с покрытием сёрфинга`],
};
const ORDER = ["form", "passport", "visa", "tickets", "insurance"];
const isDone = (s) => s === "done" || s === "not_needed";

function checklistCard(u) {
  const items = ORDER.map((k) => u.checklist.find((c) => c.item === k)).filter(Boolean);
  if (!items.length) return null;
  const doneN = items.filter((c) => isDone(c.status)).length;
  return card({},
    cardHead("Подготовка", h("span", { class: "badge" + (doneN === items.length ? " ok" : "") }, `${doneN} из ${items.length}`)),
    items.map((c) => {
      const [ico, title, hint] = ITEMS[c.item];
      const self = c.item !== "form";
      const on = isDone(c.status);
      const visa = c.item === "visa" && u.visa && u.visa.how ? u.visa : null;
      const visaHint = visa && [visa.alt ? `${VISA_HOW[visa.alt.how] || "Онлайн"} (при ВНЖ или визе ЕС/США/UK) или ${(VISA_HOW[visa.how] || "виза").toLowerCase()}` : VISA_HOW[visa.how] || "Виза",
        u.tour.departure_date && `оформить до ${dFull(addDays(u.tour.departure_date, -(VISA_LEAD[visa.how] ?? 30)))}`].filter(Boolean).join(" · ");
      return h("div", { class: "row" },
        h("div", { class: "ico" }, ico),
        h("div", { class: "grow" + (c.item === "visa" ? " tap" : ""), onclick: c.item === "visa" ? () => visaSheet(u) : null },
          h("p", { class: "title" }, title),
          h("p", { class: "hint" }, c.status === "not_needed" ? "Не нужна по твоему гражданству" : on ? "Готово" : visaHint || hint(u.tour)),
          c.item === "visa" && c.status !== "not_needed" && h("p", { class: "link" }, "Как оформить →")),
        self
          ? h("button", { class: "check" + (on ? " on" : ""), "aria-label": on ? "Отметить как не готово" : "Отметить как готово", onclick: () => toggleItem(u, c) }, "✓")
          : h("button", { class: on ? "link" : "badge warn tapb", onclick: () => go("form") }, on ? "Изменить" : "Заполнить"),
      );
    }),
  );
}

const VISA_HOW = {
  none: "Виза не нужна", eta: "Электронное разрешение (ETA)", evisa: "Электронная виза онлайн",
  voa: "Виза по прилёту", embassy: "Виза в консульстве",
};
// how many days before departure to apply, by type
const VISA_LEAD = { none: 0, eta: 14, evisa: 30, voa: 7, embassy: 60 };

function visaSheet(u) {
  const v = u.visa || {};
  const t = u.tour;
  const g = v.guide;
  const url = v.url || (g && g.url);
  const facts = [v.stay_days && `до ${v.stay_days} ${plural(v.stay_days, "дня", "дней", "дней")} в стране`, v.fee && `сбор: ${v.fee}`].filter(Boolean);
  sheet(
    h("h2", {}, `Виза: ${t.destination}`),
    !v.how
      ? card({}, h("p", {}, u.form && u.form.completed_at
        ? "По твоему гражданству у нас нет готового ответа — менеджер проверит и подскажет."
        : "Заполни анкету — по гражданству подскажем, нужна ли виза и как её оформить."))
      : card({},
        cardHead("Что нужно", v.how === "none" ? h("span", { class: "badge ok" }, "Без визы") : h("span", { class: "badge warn" }, "Нужно оформить")),
        h("p", { class: "mid" }, VISA_HOW[v.how] || v.how),
        facts.length > 0 && h("p", { class: "muted" }, facts.join(" · ")),
        v.note_ru && h("p", { class: "pre", style: "margin-top:8px" }, v.note_ru),
        v.processing && h("p", { class: "muted", style: "margin-top:6px" }, `Сроки: ${v.processing}`),
        v.how !== "none" && t.departure_date && h("p", { class: "hint", style: "margin-top:8px" },
          `Лучше подать до ${dFull(addDays(t.departure_date, -(VISA_LEAD[v.how] || 30)))}`),
        v.uncertain && h("p", { class: "hint warn", style: "margin-top:8px" }, "Часть данных официально не подтверждена — уточни у менеджера перед подачей.")),
    v.alt && card({},
      cardHead("Проще — если подходишь", h("span", { class: "badge ok" }, VISA_HOW[v.alt.how] || v.alt.how)),
      v.alt.condition_ru && h("p", { class: "pre" }, v.alt.condition_ru),
      [v.alt.stay_days && `до ${v.alt.stay_days} дней`, v.alt.fee && `сбор: ${v.alt.fee}`].filter(Boolean).length > 0 &&
        h("p", { class: "muted", style: "margin-top:6px" }, [v.alt.stay_days && `до ${v.alt.stay_days} дней`, v.alt.fee && `сбор: ${v.alt.fee}`].filter(Boolean).join(" · ")),
      v.alt.url && h("button", { class: "btn", onclick: () => openLink(v.alt.url) }, "Подать онлайн")),
    g && g.documents && g.documents.length > 0 && card({}, cardHead("Подготовь"), h("ul", { class: "list" }, g.documents.map((d) => h("li", {}, d)))),
    g && g.steps && g.steps.length > 0 && card({}, cardHead(g.title || "Как подать"), h("ol", { class: "list" }, g.steps.map((s) => h("li", {}, s)))),
    g && g.tips && g.tips.length > 0 && card({}, cardHead("Важно"), h("ul", { class: "list" }, g.tips.map((s) => h("li", {}, s)))),
    v.general_note_ru && h("p", { class: "muted", style: "margin-top:12px" }, v.general_note_ru),
    url && h("button", { class: "btn coral", onclick: () => openLink(url) }, "Открыть официальный сайт"),
    h("button", { class: "btn ghost", onclick: askManager }, "Вопрос по визе — написать менеджеру"),
    h("p", { class: "muted", style: "margin-top:12px" }, "Правила въезда меняются — перед подачей сверься с официальным сайтом."),
  );
}

async function toggleItem(u, c) {
  const next = isDone(c.status) ? "open" : "done";
  const prev = c.status;
  c.status = next;
  render();
  try {
    await api("POST", "/checklist", { participant_id: u.participant_id, item: c.item, status: next });
    haptic("success");
  } catch (e) {
    c.status = prev;
    render();
    toast(e.message);
  }
}

function viewPay() {
  const u = current(), p = u.payment, t = u.tour;
  const total = p && p.price !== null ? p.price - p.discount : null;
  const KIND = { deposit: "Предоплата", payment: "Оплата", bonus: "Бонус", refund: "Возврат" };
  return [
    hero({ tag: "Оплата", title: t.destination, sub: range(t.departure_date, t.return_date), dark: true, code: codeOf(t) }),
    tourChips(),
    h("div", { class: "section" },
      payCard(u, false),
      p && total !== null && card({},
        cardHead("Расчёт"),
        h("div", { class: "split" }, h("span", {}, "Стоимость тура"), h("b", {}, money(p.price))),
        p.discount > 0 && h("div", { class: "split" }, h("span", {}, "Скидка"), h("b", {}, "−" + money(p.discount))),
        h("div", { class: "split" }, h("span", {}, "Оплачено"), h("b", {}, money(p.paid))),
        h("div", { class: "split" }, h("span", {}, "Осталось"), h("b", {}, money(p.balance))),
      ),
      p && p.items.length > 0 && card({},
        cardHead("История оплат"),
        p.items.map((r) => h("div", { class: "row" },
          h("div", { class: "ico" }, r.kind === "bonus" ? "🎁" : r.kind === "refund" ? "↩️" : "💶"),
          h("div", { class: "grow" }, h("p", { class: "title" }, KIND[r.kind] || "Оплата"), h("p", { class: "hint" }, dFull(r.paid_at) + (r.note ? " · " + r.note : ""))),
          h("div", { style: "text-align:right" },
            h("p", { class: "title" }, money(r.amount_eur)),
            r.currency !== "EUR" && h("p", { class: "hint" }, money(r.amount, r.currency))),
        )),
      ),
      h("p", { class: "muted", style: "margin-top:14px" }, "Оплаты вносит менеджер. После каждой оплаты в бот приходит подтверждение."),
      h("button", { class: "btn ghost", onclick: askManager }, "Вопрос по оплате — написать менеджеру"),
    ),
  ];
}

function viewFlight() {
  const u = current(), t = u.tour;
  return [
    hero({ tag: "Рейс и трансфер", title: "Как ты летишь?", sub: `${t.destination} · ${range(t.departure_date, t.return_date)}`, dark: true }),
    tourChips(),
    h("div", { class: "section" },
      t.transfer_note && card({}, cardHead("Трансфер"), h("p", { class: "pre" }, t.transfer_note)),
      flightForm(u, "arrival", "🛬 Прилёт", t.departure_date),
      flightForm(u, "departure", "🛫 Обратный вылет", t.return_date),
      h("p", { class: "muted", style: "margin-top:14px" }, "Время — местное, как в билете. Если рейс поменяется, просто обнови его здесь."),
    ),
  ];
}

function flightForm(u, dir, title, defaultDate) {
  const f = u.flights[dir] || {};
  const no = h("input", { placeholder: "Номер рейса, напр. FR 1234", value: f.flight_no || "", autocapitalize: "characters", autocomplete: "off" });
  const at = h("input", { type: "datetime-local", value: f.local_at ? f.local_at.slice(0, 16) : "" });
  if (!f.local_at && defaultDate) at.min = addDays(defaultDate, -3) + "T00:00";
  const ap = h("input", { placeholder: "Аэропорт, напр. Агадир AGA", value: f.airport || "" });
  const self = h("input", { type: "checkbox" });
  self.checked = Boolean(f.self_transfer);
  const fields = h("div", {}, h("label", { class: "field" }, "Рейс", no),
    h("div", { class: "field-row" }, h("label", { class: "field" }, "Дата и время", at), h("label", { class: "field" }, "Аэропорт", ap)));
  const sync = () => { fields.style.display = self.checked ? "none" : ""; };
  self.addEventListener("change", sync);
  sync();
  const err = h("p", { class: "err" });
  const btn = h("button", { class: "btn" }, "Сохранить");
  btn.addEventListener("click", async () => {
    err.textContent = "";
    btn.disabled = true;
    try {
      const res = await api("POST", "/flight", {
        participant_id: u.participant_id, direction: dir, self_transfer: self.checked,
        flight_no: no.value, local_at: at.value, airport: ap.value,
      });
      u.flights[dir] = res.flight;
      haptic("success");
      toast("Сохранили ✓ Команда увидит рейс");
    } catch (e) {
      err.textContent = e.message;
      haptic("error");
    } finally {
      btn.disabled = false;
    }
  });
  return card({}, h("h2", {}, title), fields, h("label", { class: "toggle" }, self, "Доберусь сам(а), трансфер не нужен"), err, btn);
}

// ---------------------------------------------------------------------------
// questionnaire (replaces the Google Form «Информация участника тура»)
// ---------------------------------------------------------------------------

const CITIZENSHIP = [
  ["RU", "Россия"], ["BY", "Беларусь"], ["UA", "Украина"], ["KZ", "Казахстан"], ["CZ", "Чехия"], ["SK", "Словакия"],
  ["PL", "Польша"], ["DE", "Германия"], ["UZ", "Узбекистан"], ["KG", "Кыргызстан"], ["AM", "Армения"], ["AZ", "Азербайджан"],
  ["GE", "Грузия"], ["MD", "Молдова"], ["IL", "Израиль"], ["RS", "Сербия"], ["LT", "Литва"], ["LV", "Латвия"], ["EE", "Эстония"],
  ["XX", "Другое"],
];
const SIZES = ["XS", "S", "M", "L", "XL", "XXL"].map((s) => [s, s]);
const DIETS = [["Всеядный", "Всеядный 🥩"], ["Вегетарианец", "Вегетарианец 🥗"], ["Веган", "Веган 🌱"], ["Без лактозы", "Без лактозы 🥛"], ["other", "Другое"]];
const SURF_LEVELS = [["none", "Ни разу"], ["tried", "Пробовал(а) пару раз"], ["beginner", "Начинающий"], ["confident", "Уверенно катаюсь"]];
const SOURCES = [["Instagram", "Instagram"], ["Telegram", "Telegram"], ["Друзья", "Друзья"], ["Уже ездил(а) с вами", "Уже ездил(а) с вами"], ["other", "Другое"]];

function viewForm() {
  const u = current(), t = u.tour, saved = u.form;
  const tgUser = (tg.initDataUnsafe && tg.initDataUnsafe.user) || {};
  const f = {
    ...saved,
    full_name: saved.full_name || [tgUser.first_name, tgUser.last_name].filter(Boolean).join(" "),
    extras: saved.extras || [],
  };
  const dietKnown = DIETS.some(([v]) => v === f.diet);
  const srcKnown = SOURCES.some(([v]) => v === f.source);

  const input = (key, props = {}) => {
    const el = h(props.multiline ? "textarea" : "input", { ...props, multiline: null, value: f[key] || "" });
    el.addEventListener("input", () => { f[key] = el.value; });
    return el;
  };
  const field = (label, el, hint) => h("label", { class: "field" }, label, el, hint && h("span", { class: "fhint" }, hint));
  const block = (label, el) => h("div", { class: "field" }, label, el);

  // citizenship: select + free text for «Другое»
  const citSel = h("select", {}, h("option", { value: "" }, "Выбери страну"), CITIZENSHIP.map(([v, l]) => h("option", { value: v }, l)));
  citSel.value = f.citizenship || (f.citizenship_other ? "XX" : "");
  const citOther = input("citizenship_other", { placeholder: "Какое гражданство?" });
  const citOtherField = field("Гражданство (другое)", citOther);
  const syncCit = () => { citOtherField.style.display = citSel.value === "XX" ? "" : "none"; };
  citSel.addEventListener("change", syncCit);
  syncCit();

  // diet: chips + free text for «Другое»
  let dietChip = dietKnown ? f.diet : f.diet ? "other" : null;
  const dietOther = h("input", { placeholder: "Например: не ем рыбу, без глютена", value: dietKnown ? "" : f.diet || "" });
  const dietOtherWrap = h("div", { style: "margin-top:8px" }, dietOther);
  const syncDiet = () => { dietOtherWrap.style.display = dietChip === "other" ? "" : "none"; };
  syncDiet();

  let srcChip = srcKnown ? f.source : f.source ? "other" : null;
  const srcOther = h("input", { placeholder: "Откуда?", value: srcKnown ? "" : f.source || "" });
  const srcOtherWrap = h("div", { style: "margin-top:8px" }, srcOther);
  const syncSrc = () => { srcOtherWrap.style.display = srcChip === "other" ? "" : "none"; };
  syncSrc();

  const consent = h("input", { type: "checkbox" });
  consent.checked = Boolean(saved.consent);
  const err = h("p", { class: "err" });
  const btn = h("button", { class: "btn coral" }, saved.completed_at ? "Сохранить изменения" : "Отправить анкету");

  btn.addEventListener("click", async () => {
    err.textContent = "";
    btn.disabled = true;
    try {
      const res = await api("POST", "/form", {
        participant_id: u.participant_id,
        full_name: f.full_name, birth_date: f.birth_date, citizenship: citSel.value, citizenship_other: f.citizenship_other,
        city: f.city, phone: f.phone, email: f.email, instagram: f.instagram, emergency_contact: f.emergency_contact,
        tshirt_size: f.tshirt_size, diet: dietChip === "other" ? dietOther.value : dietChip, allergies: f.allergies,
        surf_level: f.surf_level, room_pref: f.room_pref, extras: f.extras, occupation: f.occupation,
        motivation: f.motivation, expectations: f.expectations, source: srcChip === "other" ? srcOther.value : srcChip,
        slogan: f.slogan, consent: consent.checked,
      });
      u.form = res.form;
      u.visa = res.visa_card;
      const item = u.checklist.find((c) => c.item === "form");
      if (item) item.status = "done";
      else u.checklist.push({ item: "form", status: "done" });
      const visa = u.checklist.find((c) => c.item === "visa");
      if (res.visa_required && !visa) u.checklist.push({ item: "visa", status: "open" });
      if (res.visa_required && visa && visa.status === "not_needed") visa.status = "open";
      if (!res.visa_required && visa && visa.status === "open") visa.status = "not_needed";
      haptic("success");
      toast(res.first ? "Анкета отправлена ✓ Спасибо!" : "Сохранили ✓");
      go("tour");
    } catch (e) {
      err.textContent = e.message;
      haptic("error");
      err.scrollIntoView({ block: "center", behavior: "smooth" });
    } finally {
      btn.disabled = false;
    }
  });

  return [
    hero({ tag: "Анкета участника", title: "Расскажи о себе", sub: `${t.destination} · ${range(t.departure_date, t.return_date)}`, dark: true }),
    h("div", { class: "section form" },
      card({},
        cardHead("Основное"),
        field("Имя и фамилия *", input("full_name", { autocomplete: "name" })),
        h("div", { class: "field-row" },
          field("Дата рождения *", input("birth_date", { type: "date" })),
          field("Гражданство *", citSel)),
        citOtherField,
        field("Город, где живёшь", input("city", { placeholder: "Например, Прага" })),
      ),
      card({},
        cardHead("Связь"),
        field("Телефон *", input("phone", { type: "tel", placeholder: "+420 777 123 456", autocomplete: "tel" })),
        field("Почта *", input("email", { type: "email", placeholder: "name@mail.com", autocomplete: "email" })),
        field("Instagram", input("instagram", { placeholder: "@nickname", autocapitalize: "off" })),
        field("Экстренный контакт *", input("emergency_contact", { placeholder: "Мама Анна, +7 900 123-45-67" }), "Кому звонить, если что-то случится"),
      ),
      card({},
        cardHead("В туре"),
        block("Размер футболки *", chipGroup(SIZES, f.tshirt_size, (v) => { f.tshirt_size = v; })),
        block("Питание *", chipGroup(DIETS, dietChip, (v) => { dietChip = v; syncDiet(); })),
        dietOtherWrap,
        field("Аллергии", input("allergies", { placeholder: "Если нет — оставь пустым" })),
        block("Опыт сёрфинга *", chipGroup(SURF_LEVELS, f.surf_level, (v) => { f.surf_level = v; })),
        field("Расселение", input("room_pref", { multiline: true, rows: "2", placeholder: "С кем хочешь жить? Если едешь с другом — напиши имя" })),
        t.extras_options.length > 0 && block("Хочу попробовать (за доп. плату)",
          chipGroup(t.extras_options.map((x) => [x, x]), f.extras, (v) => { f.extras = v; }, true)),
      ),
      card({},
        cardHead("Немного о тебе"),
        field("Чем занимаешься", input("occupation", { placeholder: "Профессия или сфера" })),
        field("Что побудило поехать с WannaSurf?", input("motivation", { multiline: true, rows: "2" })),
        field("Чего ждёшь от поездки?", input("expectations", { multiline: true, rows: "2" })),
        block("Откуда о нас узнал(а)", chipGroup(SOURCES, srcChip, (v) => { srcChip = v; syncSrc(); })),
        srcOtherWrap,
        field("Твой слоган по жизни 😎", input("slogan")),
      ),
      h("label", { class: "toggle consent" }, consent, "Согласен(на) на обработку персональных данных для организации тура *"),
      err,
      btn,
      h("p", { class: "muted", style: "margin-top:10px" }, "Анкету видят только команда WannaSurf и вожатый твоего тура."),
    ),
  ];
}

function viewTrips() {
  const d = state.data;
  const n = d.stats.trips, c = d.stats.countries;
  return [
    hero({ tag: "Мои поездки", title: n ? `${n} ${plural(n, "тур", "тура", "туров")} с WannaSurf` : "Первая поездка впереди", sub: c ? `${c} ${plural(c, "страна", "страны", "стран")}` : null, dark: true }),
    h("div", { class: "section" },
      d.upcoming.length > 0 && card({}, cardHead("Скоро"), d.upcoming.map((u) => tripRow({
        title: u.tour.destination, country_code: codeOf(u.tour), start_date: u.tour.departure_date, end_date: u.tour.return_date,
      }, true))),
      n > 0
        ? card({}, cardHead("Где мы уже были"), d.trips.map((t) => tripRow({ ...t, country_code: t.country_code || COUNTRY[t.destination] })))
        : card({}, h("div", { class: "empty" }, h("div", { class: "e" }, "🗺️"), h("p", { class: "muted" }, "Здесь соберутся все твои поездки с нами."))),
    ),
  ];
}

function tripRow(t, soon) {
  return h("div", { class: "row trip" },
    h("div", { class: "ico" }, flag(t.country_code)),
    h("div", { class: "grow" }, h("p", { class: "title" }, t.destination || t.title), h("p", { class: "hint" }, range(t.start_date, t.end_date))),
    soon && h("span", { class: "badge ok" }, "Скоро"),
  );
}

// ---------------------------------------------------------------------------
// team
// ---------------------------------------------------------------------------

let teamLoading = null;
function loadTeam() {
  if (!teamLoading) {
    teamLoading = api("GET", "/staff/tours")
      .then((r) => { state.team = r; }, (e) => { state.team = { error: e.message }; })
      .finally(() => { teamLoading = null; if (state.tab === "team" && !document.querySelector(".sheet-bg")) render(); });
  }
  return teamLoading;
}

function viewTeam() {
  const canPay = ["admin", "manager"].includes(state.data.staff.role);
  const body = !state.team
    ? h("div", { class: "boot", style: "height:30vh" }, h("div", { class: "spinner" }))
    : state.team.error
    ? card({}, h("p", { class: "err" }, state.team.error), h("button", { class: "btn", onclick: () => { state.team = null; render(); loadTeam(); } }, "Повторить"))
    : !state.team.tours.length
    ? card({}, h("p", { class: "muted" }, "Ближайших туров нет."))
    : state.team.tours.map((t) => teamTour(t, canPay));
  return [
    hero({ tag: "Команда", title: "Туры и оплаты", sub: `${state.data.staff.name}`, dark: true }),
    h("div", { class: "section" }, body),
  ];
}

function teamTour(t, canPay) {
  const people = t.participants;
  const expected = people.reduce((s, p) => s + (p.payment.price !== null ? p.payment.price - p.payment.discount : 0), 0);
  const paid = people.reduce((s, p) => s + p.payment.paid, 0);
  const noFlight = people.filter((p) => !p.arrival).length;
  const open = state.teamOpen[t.id];
  return card({ class: "card team-tour" },
    h("div", { class: "card-head", style: "cursor:pointer", onclick: () => { state.teamOpen[t.id] = !open; render(); } },
      h("div", {},
        h("p", { class: "mid" }, `${flag(codeOf(t))} ${t.title}`, t.is_test ? " · тест" : ""),
        h("p", { class: "hint muted" }, `${range(t.departure_date, t.return_date)} · ${people.length} ${plural(people.length, "участник", "участника", "участников")}`),
      ),
      h("span", { class: "link" }, open ? "Свернуть" : "Открыть"),
    ),
    h("div", { class: "split", style: "margin-top:8px" },
      h("span", {}, "Оплачено ", h("b", {}, money(paid)), expected ? ` из ${money(expected)}` : ""),
      noFlight > 0 && h("span", {}, "без рейса: ", h("b", {}, String(noFlight)))),
    open && h("div", { class: "people" },
      canPay && h("button", { class: "btn coral small", onclick: () => addParticipantSheet(t) }, "＋ Добавить участника"),
      canPay && h("button", { class: "link", style: "margin:12px 0 4px", onclick: () => tourPriceSheet(t) }, `Цена тура: ${t.price_eur !== null ? money(t.price_eur) : "не задана"} · изменить`),
      people.map((p) => {
        const pay = p.payment;
        const total = pay.price !== null ? pay.price - pay.discount : null;
        const status = total === null ? h("span", { class: "badge" }, "нет цены")
          : pay.balance === 0 ? h("span", { class: "badge ok" }, "оплачено")
          : h("span", { class: "badge warn" }, "−" + money(pay.balance));
        return h("div", { class: "row person", onclick: () => personSheet(t, p, canPay) },
          h("div", { class: "ico", title: p.in_bot ? "В боте" : "Ещё не открыл бота" }, p.in_bot ? "🤙" : "⏳"),
          h("div", { class: "grow" },
            h("p", { class: "title" }, p.full_name),
            h("p", { class: "hint" }, [p.username && "@" + p.username, p.form_done ? "анкета ✓" : "без анкеты", `прилёт: ${p.arrival || "—"}`]
              .filter(Boolean).join(" · "))),
          status);
      }),
    ),
  );
}

function sheet(...kids) {
  const bg = h("div", { class: "sheet-bg" });
  const body = h("div", { class: "sheet" }, h("div", { class: "grip" }), ...kids);
  const close = () => {
    bg.remove();
    setBack(state.tab === "form" ? formBack : null);
    if (state.tab === "team") render(); // the list may have changed while the sheet was open
  };
  close.body = body;
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.append(body);
  document.body.append(bg);
  setBack(close);
  return close;
}

const inviteText = (tourTitle) =>
  `Привет! Это твоя личная ссылка в бот WannaSurf для тура «${tourTitle}»: там анкета участника, оплата, рейс и всё по поездке 🏄`;

function linkCard(link, tourTitle, title) {
  const box = h("input", { readonly: true, value: link, class: "linkbox", onclick: (e) => e.target.select() });
  return card({},
    cardHead(title || "Личная ссылка"),
    box,
    h("div", { class: "field-row" },
      h("button", { class: "btn ghost", onclick: () => copyText(link, box) }, "Скопировать"),
      h("button", { class: "btn", onclick: () => shareLink(link, inviteText(tourTitle)) }, "Отправить")),
    h("p", { class: "muted", style: "margin-top:8px" }, "Человек нажимает ссылку → «Старт» → бот здоровается и даёт заполнить анкету."));
}

function addParticipantSheet(t) {
  const name = h("input", { placeholder: "Имя и фамилия", autocomplete: "off" });
  const user = h("input", { placeholder: "@nickname (необязательно)", autocapitalize: "off", autocomplete: "off" });
  const phone = h("input", { type: "tel", placeholder: "Телефон (необязательно)" });
  const err = h("p", { class: "err" });
  const btn = h("button", { class: "btn coral" }, "Добавить и получить ссылку");
  const close = sheet(
    h("h2", {}, "Новый участник"),
    h("p", { class: "muted" }, `${flag(codeOf(t))} ${t.title} · ${range(t.departure_date, t.return_date)}`),
    card({},
      h("label", { class: "field" }, "Имя и фамилия *", name),
      h("label", { class: "field" }, "Ник в Telegram", user),
      h("label", { class: "field" }, "Телефон", phone),
      err, btn),
  );
  btn.addEventListener("click", async () => {
    err.textContent = "";
    btn.disabled = true;
    try {
      const res = await api("POST", "/staff/participant", { tour_id: t.id, full_name: name.value, username: user.value, phone: phone.value });
      haptic("success");
      close.body.replaceChildren(
        h("div", { class: "grip" }),
        h("h2", {}, `Готово: ${name.value.trim()}`),
        h("p", { class: "muted" }, "Отправь человеку эту ссылку вместо Google-формы."),
        linkCard(res.link, res.tour),
        h("button", { class: "btn ghost", onclick: close }, "Закрыть"),
      );
      loadTeam();
    } catch (e) {
      err.textContent = e.message;
      haptic("error");
      btn.disabled = false;
    }
  });
}

const FORM_ROWS = [
  ["birth_date", "Дата рождения", (v) => dFull(v)],
  ["citizenship", "Гражданство", (v, f) => (CITIZENSHIP.find(([c]) => c === v) || [null, f.citizenship_other || v])[1]],
  ["phone", "Телефон"], ["email", "Почта"], ["instagram", "Instagram", (v) => "@" + v], ["city", "Город"],
  ["emergency_contact", "Экстренный контакт"], ["tshirt_size", "Футболка"], ["diet", "Питание"], ["allergies", "Аллергии"],
  ["surf_level", "Опыт сёрфинга", (v) => (SURF_LEVELS.find(([c]) => c === v) || [null, v])[1]],
  ["room_pref", "Расселение"], ["extras", "Доп. опции", (v) => (v.length ? v.join(", ") : null)],
  ["occupation", "Чем занимается"], ["motivation", "Что побудило"], ["expectations", "Ожидания"], ["source", "Откуда узнал(а)"],
  ["slogan", "Слоган"],
];

function formAnswers(f) {
  const rows = FORM_ROWS.map(([k, label, fmt]) => {
    const v = k === "citizenship" ? f.citizenship || f.citizenship_other : f[k]; // «Другое» is stored apart
    const shown = v === null || v === undefined || v === "" ? null : fmt ? fmt(v, f) : v;
    return shown ? h("div", { class: "qa" }, h("span", {}, label), h("b", {}, String(shown))) : null;
  }).filter(Boolean);
  return rows;
}

function personSheet(t, p, canPay) {
  const answers = h("div", {}, h("p", { class: "muted" }, "Загружаем анкету…"));
  const formCard = card({}, cardHead("Анкета", p.form_done ? h("span", { class: "badge ok" }, "Заполнена") : h("span", { class: "badge warn" }, "Не заполнена")), answers);
  if (!canPay) {
    // Coordinators see the status only; answers and personal links are for admins and managers.
    answers.replaceChildren(h("p", { class: "muted" }, p.form_done ? "Анкета заполнена. Ответы видят админ и менеджеры." : "Анкета ещё не заполнена."));
    sheet(h("h2", {}, p.full_name), h("p", { class: "muted" }, [p.username && "@" + p.username, t.title].filter(Boolean).join(" · ")), formCard);
    return;
  }
  api("GET", `/staff/participant?id=${p.id}`).then((r) => {
    answers.replaceChildren(...(r.form.completed_at
      ? formAnswers(r.form)
      : [h("p", { class: "muted" }, p.in_bot ? "Человек в боте, но анкету ещё не заполнил — бот напомнит." : "Человек ещё не открыл бота. Отправь ему личную ссылку.")]));
  }).catch((e) => answers.replaceChildren(h("p", { class: "err" }, e.message)));
  const pay = p.payment;
  const amount = h("input", { type: "number", inputmode: "decimal", step: "0.01", placeholder: "Сумма" });
  const currency = h("select", {}, ["EUR", "CZK", "RUB", "USD", "PLN", "UAH", "KZT", "GBP"].map((c) => h("option", { value: c }, c)));
  const eur = h("input", { type: "number", inputmode: "decimal", step: "0.01", placeholder: "Сколько это в евро" });
  const eurField = h("label", { class: "field" }, "В евро (для расчёта остатка)", eur);
  const kind = h("select", {}, [["deposit", "Предоплата"], ["payment", "Оплата"], ["bonus", "Бонус / скидка"], ["refund", "Возврат"]].map(([v, l]) => h("option", { value: v }, l)));
  kind.value = pay.paid > 0 ? "payment" : "deposit";
  const date = h("input", { type: "date", value: state.data.today });
  const note = h("input", { placeholder: "Комментарий (необязательно)", maxlength: "200" });
  const syncCur = () => { eurField.style.display = currency.value === "EUR" ? "none" : ""; };
  currency.addEventListener("change", syncCur);
  syncCur();
  const err = h("p", { class: "err" });
  const save = h("button", { class: "btn coral" }, "Записать оплату");

  const price = h("input", { type: "number", inputmode: "decimal", placeholder: t.price_eur !== null ? `как у тура: ${t.price_eur}` : "Цена, €", value: "" });
  const disc = h("input", { type: "number", inputmode: "decimal", placeholder: "0", value: pay.discount ? String(pay.discount) : "" });
  const due = h("input", { type: "date", value: pay.due_date || "" });
  const savePrice = h("button", { class: "btn ghost" }, "Сохранить цену и срок");

  const close = sheet(
    h("h2", {}, p.full_name),
    h("p", { class: "muted" }, [p.username && "@" + p.username, t.title].filter(Boolean).join(" · ")),
    card({},
      h("div", { class: "split" }, h("span", {}, "Цена"), h("b", {}, pay.price !== null ? money(pay.price) : "не задана")),
      pay.discount > 0 && h("div", { class: "split" }, h("span", {}, "Скидка"), h("b", {}, money(pay.discount))),
      h("div", { class: "split" }, h("span", {}, "Оплачено"), h("b", {}, money(pay.paid))),
      pay.balance !== null && h("div", { class: "split" }, h("span", {}, "Осталось"), h("b", {}, money(pay.balance))),
      h("div", { class: "split" }, h("span", {}, "Прилёт / вылет"), h("b", {}, `${p.arrival || "—"} / ${p.departure || "—"}`)),
    ),
    !p.in_bot && p.link && linkCard(p.link, t.title, "Личная ссылка — ещё не в боте"),
    formCard,
    card({},
      cardHead("Новая оплата"),
      h("div", { class: "field-row" }, h("label", { class: "field" }, "Сумма", amount), h("label", { class: "field", style: "flex:.6" }, "Валюта", currency)),
      eurField,
      h("div", { class: "field-row" }, h("label", { class: "field" }, "Тип", kind), h("label", { class: "field" }, "Дата", date)),
      h("label", { class: "field" }, "Комментарий", note),
      err, save,
      h("p", { class: "muted", style: "margin-top:8px" }, "Участнику придёт подтверждение в бот с остатком и сроком."),
    ),
    card({},
      cardHead("Цена и срок для участника"),
      h("div", { class: "field-row" }, h("label", { class: "field" }, "Своя цена, €", price), h("label", { class: "field" }, "Скидка, €", disc)),
      h("label", { class: "field" }, "Остаток оплатить до", due),
      savePrice,
    ),
    h("button", { class: "btn ghost danger", onclick: () => confirmBox(`Убрать ${p.full_name} из тура?`, removePerson) }, "Убрать из тура"),
  );

  async function removePerson() {
    try {
      await api("POST", "/staff/participant/cancel", { participant_id: p.id });
      haptic("success");
      toast("Убрали из тура");
      close();
      await refreshAll();
    } catch (e) {
      toast(e.message);
    }
  }

  save.addEventListener("click", async () => {
    err.textContent = "";
    save.disabled = true;
    try {
      const res = await api("POST", "/staff/payment", {
        participant_id: p.id, amount: Number(amount.value), currency: currency.value,
        amount_eur: currency.value === "EUR" ? Number(amount.value) : Number(eur.value),
        kind: kind.value, paid_at: date.value, note: note.value || null,
      });
      haptic("success");
      toast(res.notified ? "Записали ✓ Участнику ушло подтверждение" : "Записали ✓");
      close();
      await refreshAll();
    } catch (e) {
      err.textContent = e.message;
      haptic("error");
    } finally {
      save.disabled = false;
    }
  });
  savePrice.addEventListener("click", async () => {
    savePrice.disabled = true;
    try {
      await api("POST", "/staff/price", {
        participant_id: p.id, price_eur: price.value === "" ? null : Number(price.value),
        discount_eur: disc.value === "" ? 0 : Number(disc.value), balance_due_date: due.value || null,
      });
      haptic("success");
      toast("Сохранили ✓");
      close();
      await refreshAll();
    } catch (e) {
      toast(e.message);
    } finally {
      savePrice.disabled = false;
    }
  });
}

function tourPriceSheet(t) {
  const price = h("input", { type: "number", inputmode: "decimal", placeholder: "Цена тура, €", value: t.price_eur !== null ? String(t.price_eur) : "" });
  const btn = h("button", { class: "btn coral" }, "Сохранить");
  const close = sheet(h("h2", {}, t.title), h("p", { class: "muted" }, "Цена по умолчанию для всех участников тура"), h("label", { class: "field" }, "Цена, €", price), btn);
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await api("POST", "/staff/price", { tour_id: t.id, price_eur: price.value === "" ? null : Number(price.value) });
      haptic("success");
      toast("Сохранили ✓");
      close();
      await refreshAll();
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
    }
  });
}

async function refreshAll() {
  const [me] = await Promise.all([api("GET", "/me"), loadTeam()]);
  state.data = me;
  render();
}

// ---------------------------------------------------------------------------
// shell
// ---------------------------------------------------------------------------

function tabs() {
  const d = state.data;
  const list = [["tour", "🏄", "Тур"]];
  if (d.upcoming.length) list.push(["pay", "💶", "Оплата"], ["flight", "✈️", "Рейс"]);
  list.push(["trips", "🌍", "Поездки"]);
  if (d.staff) list.push(["team", "🛠️", "Команда"]);
  return h("nav", { class: "tabs" }, list.map(([id, ico, label]) =>
    h("button", { class: state.tab === id ? "on" : "", onclick: () => go(id) }, h("span", { class: "ti" }, ico), label)));
}

function go(tab) {
  state.tab = tab;
  if (tab === "team" && !state.team) loadTeam();
  try { tg.HapticFeedback.selectionChanged(); } catch (_) { /* ignore */ }
  render();
  window.scrollTo(0, 0);
}

const VIEWS = { tour: viewTour, form: viewForm, pay: viewPay, flight: viewFlight, trips: viewTrips, team: viewTeam };

function render() {
  const d = state.data;
  if (!d.upcoming.length && ["pay", "flight", "form"].includes(state.tab)) state.tab = "tour";
  if (state.tab === "team" && !d.staff) state.tab = "tour";
  if (state.tab === "team" && !state.team && !teamLoading) loadTeam();
  if (state.tab === "form") { if (backHandler !== formBack) setBack(formBack); } else if (backHandler === formBack) setBack(null);
  const app = document.getElementById("app");
  app.replaceChildren(...[VIEWS[state.tab]()].flat().filter(Boolean), tabs());
}

function fatal(title, text, action) {
  document.getElementById("app").replaceChildren(
    hero({ tag: "WannaSurf", title, dark: true }),
    h("div", { class: "section" }, card({}, h("p", {}, text), action)),
  );
}

async function boot() {
  if (!tg || !tg.initData) {
    fatal("Мой кабинет", "Кабинет открывается внутри Telegram — через бота WannaSurf.",
      h("a", { class: "btn coral", href: `https://t.me/${BOT}`, style: "text-decoration:none" }, "Открыть @" + BOT));
    return;
  }
  tg.ready();
  tg.expand();
  try {
    tg.setHeaderColor("#F7F2E8");
    tg.setBackgroundColor("#F7F2E8");
    tg.setBottomBarColor && tg.setBottomBarColor("#FFFCF6");
  } catch (_) { /* older clients */ }
  const wanted = new URLSearchParams(location.search).get("screen") || (tg.initDataUnsafe && tg.initDataUnsafe.start_param) || "";
  if (SCREENS.includes(wanted)) state.tab = wanted;
  try {
    state.data = await api("GET", "/me");
    render();
  } catch (e) {
    fatal("Не получилось загрузить", e.message === "unauthorized" ? "Сессия устарела — закрой и открой кабинет снова." : e.message,
      h("button", { class: "btn", onclick: () => location.reload() }, "Обновить"));
  }
}

boot();
