import { chromium, type Page, type BrowserContext } from "playwright";

export const REG_URL = "https://sundayairlines.kz/ru/services/onlajn-registraciya/";
const CHECKIN_BASE = "https://booking.sundayairlines.kz/new/#/checkin/";

export interface CheckinData {
  lastname: string;
  ticket: string;
  flightnumber: string;
  flightdate: string; // ДД.ММ.ГГГГ
}

export interface CheckinResult {
  ok: boolean;
  checkinUrl: string | null;
}

// Колбэк лога: каждая строка уходит в БД, чтобы UI показывал прогресс «вживую».
export type LogFn = (line: string) => void | Promise<void>;

function buildDirectUrl(d: CheckinData): string {
  const q = (s: string) => encodeURIComponent(s);
  return (
    `${CHECKIN_BASE}?lastname=${q(d.lastname)}` +
    `&ticket=${q(d.ticket)}` +
    `&flightnumber=${q(String(d.flightnumber))}` +
    `&flightdate=${q(d.flightdate)}`
  );
}

export async function dismissLangModal(page: Page, log: LogFn) {
  // fancybox-попап выбора языка, который перекрывает форму
  const selectors = [
    "button.fancybox-close-small",
    ".fancybox-button--close",
    "button[data-fancybox-close]",
    "[title='Close']",
  ];
  for (const sel of selectors) {
    try {
      const btn = page.locator(sel).first();
      if ((await btn.count()) && (await btn.isVisible())) {
        await btn.click();
        await page.waitForTimeout(500);
        await log("    модалка выбора языка закрыта (крестик)");
        return;
      }
    } catch {
      /* пробуем следующий селектор */
    }
  }
  try {
    if (await page.locator(".fancybox-container").first().isVisible()) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
      await log("    модалка выбора языка закрыта (Escape)");
    }
  } catch {
    /* нет модалки — ок */
  }
}

export async function dismissCookieBanner(page: Page, log: LogFn) {
  try {
    const btn = page.getByRole("button", { name: "Разрешить" });
    if ((await btn.count()) && (await btn.first().isVisible())) {
      await btn.first().click();
      await log("    cookie-баннер закрыт");
    }
  } catch {
    /* нет баннера — ок */
  }
}

async function fillFormFlow(page: Page, d: CheckinData, log: LogFn): Promise<Page> {
  await log(`Открываю страницу регистрации: ${REG_URL}`);
  await page.goto(REG_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(1500);
  await dismissLangModal(page, log);
  await dismissCookieBanner(page, log);

  // Форма, в которой есть кнопка «Отправить»
  let form = page.locator("form:has(button:has-text('Отправить'))").first();
  if ((await form.count()) === 0) form = page.locator("form").first();
  if ((await form.count()) === 0) throw new Error("Не нашёл форму на странице");

  const fields = form.locator("input:visible");
  const n = await fields.count();
  await log(`    видимых полей в форме: ${n}`);

  const values = [d.lastname, d.ticket, String(d.flightnumber), d.flightdate];
  if (n < values.length) {
    throw new Error(`Полей меньше, чем ожидалось (${n} < ${values.length}). Разметка изменилась.`);
  }

  const labels = ["фамилия", "билет", "рейс", "дата"];
  for (let i = 0; i < values.length; i++) {
    const fld = fields.nth(i);
    await fld.click();
    try {
      await fld.fill("");
    } catch {
      /* поле под маской — печатаем как есть */
    }
    await fld.pressSequentially(values[i], { delay: 40 });
    await log(`    поле ${i + 1} (${labels[i]}) ← ${values[i]}`);
  }

  await log("Нажимаю «Отправить»…");
  let submit = form.getByRole("button", { name: "Отправить" });
  if ((await submit.count()) === 0) {
    submit = form
      .locator("button:has-text('Отправить'), input[type=submit], a:has-text('Отправить')")
      .first();
  }

  // Форма с target="_blank" открывает регистрацию в новой вкладке.
  // Ждём popup на странице и (на всякий) новую страницу в контексте.
  const [popup] = await Promise.all([
    Promise.race([
      page.waitForEvent("popup", { timeout: 12000 }).catch(() => null),
      page.context().waitForEvent("page", { timeout: 12000 }).catch(() => null),
    ]),
    submit.click(),
  ]);

  if (popup) {
    await log("    открылась новая вкладка");
    await popup.waitForLoadState("domcontentloaded").catch(() => {});
    return popup;
  }
  await log("    новой вкладки нет — переход в текущей");
  return page;
}

async function goDirect(page: Page, d: CheckinData, log: LogFn): Promise<Page> {
  const url = buildDirectUrl(d);
  await log(`Открываю прямую ссылку checkin: ${url}`);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  return page;
}

async function verifyCheckin(page: Page, log: LogFn): Promise<CheckinResult> {
  await page.waitForTimeout(4000); // SPA на #/, даём прогрузиться
  const url = page.url();
  await log(`Текущий URL: ${url}`);
  const ok = url.includes("booking.sundayairlines.kz") && url.includes("checkin");
  if (ok) await log("✅ Дошли до страницы регистрации (checkin).");
  else await log("⚠️ Это не похоже на страницу checkin.");
  return { ok, checkinUrl: url };
}

// Главная функция: гоняет один прогон регистрации.
export async function runCheckin(d: CheckinData, log: LogFn): Promise<CheckinResult> {
  const headless = process.env.WORKER_HEADLESS !== "false";
  const browser = await chromium.launch({ headless, slowMo: headless ? 0 : 150 });
  const context: BrowserContext = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    locale: "ru-RU",
  });
  const page = await context.newPage();

  try {
    // Сначала пробуем через форму на сайте.
    let target = page;
    try {
      target = await fillFormFlow(page, d, log);
    } catch (e) {
      await log(`Через форму не вышло: ${String(e)}`);
    }
    let res = await verifyCheckin(target, log);

    // Если форма не привела на checkin — запасной вариант: прямая ссылка.
    if (!res.ok) {
      await log("Форма не довела до checkin — пробую прямую ссылку…");
      const direct = await goDirect(page, d, log);
      res = await verifyCheckin(direct, log);
    }
    return res;
  } finally {
    await browser.close();
  }
}
