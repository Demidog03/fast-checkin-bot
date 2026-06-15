import { chromium, type Page, type BrowserContext } from "playwright";
import { findSeats, type SeatCell, type SeatPref } from "./seat-finder";
import { REG_URL, dismissLangModal, dismissCookieBanner, type LogFn } from "./checkin";

const HOST = "https://booking.sundayairlines.kz";

// Абсолютный URL без двойных слэшей
function abs(h: string): string {
  if (/^https?:\/\//.test(h)) return h;
  return HOST.replace(/\/+$/, "") + "/" + h.replace(/^\/+/, "");
}

export interface FullCheckinData {
  lastname: string;
  ticket: string;
  flightnumber: string;
  flightdate: string; // ДД.ММ.ГГГГ
  email?: string;
}

export interface FullCheckinResult {
  ok: boolean;
  seats: string[];
  boardingPasses: string[];
  checkinUrl: string | null;
  note?: string;
}

export type ShotFn = (page: Page, name: string) => Promise<void>;

// Считывает карту мест прямо из DOM (зелёные/красные ячейки с data-place).
// Возвращает список ячеек с blockId (ряды разбиты проходом на блоки).
async function scrapeSeatMap(page: Page): Promise<SeatCell[]> {
  return page.evaluate(() => {
    const out: any[] = [];
    const rows = document.querySelectorAll(".seat-map-selector__row");
    rows.forEach((rowEl) => {
      let block = 0;
      let pendingGap = false;
      const cells = rowEl.querySelectorAll('[class*="seat-map-selector__cell"]');
      cells.forEach((cell) => {
        const cls = (cell as HTMLElement).className;
        const place = cell.getAttribute("data-place");
        const isEmpty = cls.includes("_empty");
        if (!place || isEmpty) {
          pendingGap = true;
          return;
        }
        const m = place.match(/^(\d+)([A-Z])$/);
        if (!m) return;
        if (pendingGap) {
          block++;
          pendingGap = false;
        }
        const row = parseInt(m[1], 10);
        out.push({
          seat: place,
          row,
          letter: m[2],
          free: !cls.includes("_occupied") && !cls.includes("_disabled"),
          window: cls.includes("_window"),
          aisle: cls.includes("_aisle"),
          restriction: cls.includes("_no-infants") ? "A" : "N",
          blockId: `${row}-${block}`,
        });
      });
    });
    return out;
  });
}

// Места уже зарегистрированных пассажиров (со страницы «Зарегистрированные пассажиры»).
async function scrapeRegisteredSeats(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const text = document.body.innerText || "";
    const seats: string[] = [];
    const re = /(\d{1,2}[A-K])\s*[•·\-—|]*\s*Зарегистрир/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) seats.push(m[1].toUpperCase());
    return Array.from(new Set(seats));
  });
}

// Ссылки на посадочные талоны (абсолютные).
async function scrapeBoardingPasses(page: Page): Promise<string[]> {
  const links = await page.evaluate(() =>
    Array.from(document.querySelectorAll("a[href]"))
      .map((a) => (a as HTMLAnchorElement).getAttribute("href") || "")
      .filter((h) => /boarding_pass/i.test(h))
  );
  return Array.from(new Set(links)).map(abs);
}

async function clickFirst(
  page: Page,
  selectors: Array<() => ReturnType<Page["locator"]>>,
  what: string,
  timeout = 8000
): Promise<boolean> {
  for (const make of selectors) {
    try {
      const loc = make().first();
      if ((await loc.count()) && (await loc.isVisible({ timeout }))) {
        await loc.click();
        return true;
      }
    } catch {
      /* пробуем следующий */
    }
  }
  throw new Error(`Не нашёл элемент: ${what}`);
}

// Полный проход онлайн-регистрации через реальный UI (Playwright).
export async function runFullCheckin(
  data: FullCheckinData,
  pref: SeatPref,
  log: LogFn,
  shot?: ShotFn
): Promise<FullCheckinResult> {
  const headless = process.env.WORKER_HEADLESS !== "false";
  const browser = await chromium.launch({ headless, slowMo: headless ? 0 : 120 });
  const context: BrowserContext = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    locale: "ru-RU",
  });
  let page = await context.newPage();
  const snap = async (n: string) => {
    if (shot) await shot(page, n).catch(() => {});
  };

  try {
    // --- Вход через публичную страницу онлайн-регистрации (НЕ booking /search/) ---
    await log(`Открываю онлайн-регистрацию: ${REG_URL}`);
    await page.goto(REG_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(1500);
    await dismissLangModal(page, log);
    await dismissCookieBanner(page, log);
    await snap("0_regform");

    // Форма с кнопкой «Отправить»; поля по порядку: фамилия, билет, рейс, дата
    let form = page.locator("form:has(button:has-text('Отправить'))").first();
    if ((await form.count()) === 0) form = page.locator("form").first();
    if ((await form.count()) === 0) throw new Error("Не нашёл форму онлайн-регистрации");

    const fields = form.locator("input:visible");
    const values = [data.lastname, data.ticket, String(data.flightnumber), data.flightdate];
    const labels = ["фамилия", "билет", "рейс", "дата"];
    if ((await fields.count()) < values.length) {
      throw new Error(`В форме меньше полей, чем ожидалось (${await fields.count()})`);
    }
    await log("Заполняю форму онлайн-регистрации…");
    for (let i = 0; i < values.length; i++) {
      const fld = fields.nth(i);
      await fld.click();
      await fld.fill("").catch(() => {});
      await fld.pressSequentially(values[i], { delay: 40 });
      await log(`  ${labels[i]} = ${(await fld.inputValue().catch(() => "")) || "(пусто)"}`);
    }

    // «Отправить» → booking-страница открывается в новой вкладке
    await log("Жму «Отправить»…");
    let submit = form.getByRole("button", { name: "Отправить" });
    if ((await submit.count()) === 0) {
      submit = form.locator("button:has-text('Отправить'), input[type=submit]").first();
    }
    const [popup] = await Promise.all([
      Promise.race([
        page.waitForEvent("popup", { timeout: 15000 }).catch(() => null),
        page.context().waitForEvent("page", { timeout: 15000 }).catch(() => null),
      ]),
      submit.click(),
    ]);
    if (popup) {
      page = popup; // дальше работаем на вкладке booking
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await log("Открылась вкладка регистрации.");
    } else {
      await log("Новой вкладки нет — продолжаю в текущей.");
    }
    // Booking-SPA грузится не мгновенно (~10–15с) — ждём реальной отрисовки
    await log("Жду загрузку страницы регистрации…");
    await page
      .waitForFunction(
        () =>
          /Начать|Зарегистрир|Скачать посадочн|Выберите пассажир|Отменить регистрац/i.test(
            document.body.innerText || ""
          ),
        { timeout: 35000 }
      )
      .catch(() => {});
    await page.waitForTimeout(1000);
    await snap("1_passengers");

    // --- Уже зарегистрированы? Сайт сразу показывает «Зарегистрированные пассажиры» ---
    const startBtn = await page.getByText(/Начать.*регистрац/i).count();
    const cancelBtn = await page.getByText(/Отменить.*регистрац/i).count();
    const downloadBtn = await page.getByText(/Скачать посадочн/i).count();
    const registeredWord = await page.getByText(/Зарегистрирован/i).count();
    if (!startBtn && (cancelBtn || downloadBtn || registeredWord)) {
      const seats = await scrapeRegisteredSeats(page);
      const boardingPasses = await scrapeBoardingPasses(page);
      await log(`Бронь уже зарегистрирована. Места: ${seats.join(", ") || "?"}`);
      await snap("already_registered");
      return {
        ok: true,
        seats,
        boardingPasses,
        checkinUrl: page.url(),
        note: "already-registered",
      };
    }

    // --- Экран пассажиров: жмём «Начать регистрацию» ---
    await log("Ищу кнопку «Начать регистрацию»…");
    await clickFirst(
      page,
      [
        () => page.getByRole("button", { name: /Начать.*регистрац/i }),
        () => page.getByText(/Начать.*регистрац/i),
      ],
      "кнопка «Начать регистрацию»",
      15000
    );
    await page.waitForTimeout(2500);

    // --- Карта мест ---
    await page.waitForSelector(".seat-map-selector__cell, [class*='seat-map-selector__cell']", {
      timeout: 20000,
    });
    await snap("2_seatmap");
    const cells = await scrapeSeatMap(page);
    const freeCount = cells.filter((c) => c.free).length;
    await log(`Карта мест: ${cells.length} мест, свободно ${freeCount}`);

    // Сколько пассажиров регистрируем — по числу карточек пассажиров в модалке
    let paxCount = await page.locator(".passenger-select-seat").count();
    if (!paxCount) paxCount = 1;
    await log(`Пассажиров: ${paxCount}`);

    const pick = findSeats(cells, paxCount, pref);
    if (!pick.seats.length) throw new Error("Не нашёл свободных мест под условия");
    await log(`Выбираю места (${pick.strategy}): ${pick.seats.join(", ")}`);

    // Назначаем места по пассажирам: активируем пассажира → кликаем место
    for (let i = 0; i < pick.seats.length; i++) {
      const paxItem = page.locator(".passenger-select-seat").nth(i);
      if (await paxItem.count()) {
        await paxItem.click().catch(() => {});
        await page.waitForTimeout(300);
      }
      const seatSel = `[data-place="${pick.seats[i]}"]`;
      await page.locator(seatSel).first().click();
      await log(`  место ${pick.seats[i]} → пассажир ${i + 1}`);
      await page.waitForTimeout(400);
    }
    await snap("3_seats_selected");

    // «Сохранить» места
    await clickFirst(
      page,
      [
        () => page.getByRole("button", { name: /Сохранить/i }),
        () => page.locator("button:has-text('Сохранить')"),
      ],
      "кнопка «Сохранить»"
    );
    await page.waitForTimeout(2500);
    await snap("4_services");

    // --- Экран услуг: «Продолжить» ---
    await clickFirst(
      page,
      [
        () => page.locator("[data-test-id='button-proceed']"),
        () => page.getByRole("button", { name: /Продолжить/i }),
      ],
      "кнопка «Продолжить» (услуги)"
    );
    await page.waitForTimeout(2500);
    await snap("5_order");

    // --- Экран оплаты/контактов: e-mail для посадочных ---
    if (data.email) {
      try {
        const emailInput = page
          .locator(
            "input[type='email'], input[placeholder*='mail' i], input[name*='mail' i], input[name*='email' i]"
          )
          .first();
        if ((await emailInput.count()) && (await emailInput.isVisible())) {
          await emailInput.fill(data.email);
          await log(`E-mail для посадочных: ${data.email}`);
        }
      } catch {
        await log("Поле e-mail не найдено — продолжаю без него");
      }
    }

    // Финальная кнопка регистрации (рейс бесплатный → без оплаты)
    await clickFirst(
      page,
      [
        () => page.getByRole("button", { name: /Зарегистрир/i }),
        () => page.getByRole("button", { name: /Оплатить|Подтвердить|Завершить/i }),
        () => page.locator("[data-test-id='button-proceed']"),
        () => page.getByRole("button", { name: /Продолжить/i }),
      ],
      "финальная кнопка регистрации"
    );
    await log("Жду подтверждения регистрации…");
    await page.waitForTimeout(6000);
    await snap("6_result");

    // --- Экран успеха ---
    const success = await page
      .getByText(/успешно зарегистрир/i)
      .first()
      .isVisible({ timeout: 15000 })
      .catch(() => false);

    // Ссылки на посадочные талоны
    const absPasses = await scrapeBoardingPasses(page);

    if (success) {
      await log("✅ Регистрация подтверждена сайтом.");
    } else {
      await log("⚠️ Не увидел экран успеха — проверь скриншот 6_result.");
    }

    return {
      ok: success,
      seats: pick.seats,
      boardingPasses: absPasses,
      checkinUrl: page.url(),
      note: success ? undefined : "no success screen",
    };
  } finally {
    await browser.close();
  }
}
