import "dotenv/config";
import fs from "node:fs";
import type { Page } from "playwright";
import { connectDB } from "@/lib/db";
import { Job } from "@/lib/models/Job";
import { runCheckin, type CheckinData } from "./checkin";
import { runFullCheckin, type FullCheckinData } from "./checkin-full";
import type { SeatPref } from "./seat-finder";
import { notifyTelegram, telegramConfigured, esc } from "./telegram";

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 20000);

function ts() {
  const d = new Date();
  return d.toISOString().slice(11, 19);
}
function logLine(msg: string) {
  console.log(`[${ts()}] ${msg}`);
}

// Берём ОДНО задание, которому пора, атомарно переводя его в running,
// чтобы при нескольких воркерах оно не выполнилось дважды.
async function claimDueJob() {
  return Job.findOneAndUpdate(
    { status: "scheduled", runAt: { $lte: new Date() } },
    { $set: { status: "running", startedAt: new Date(), log: "" } },
    { sort: { runAt: 1 }, new: true }
  );
}

async function processJob(job: NonNullable<Awaited<ReturnType<typeof claimDueJob>>>) {
  const id = String(job._id);
  logLine(`▶ задание ${id}: ${job.lastname} / рейс ${job.flightnumber}`);

  // Колбэк лога пишет и в консоль, и в БД (UI читает поле log).
  const buffer: string[] = [];
  let lastFlush = 0;
  const log = async (line: string) => {
    logLine(`  ${line}`);
    buffer.push(`[${ts()}] ${line}`);
    const now = Date.now();
    if (now - lastFlush > 800) {
      lastFlush = now;
      await Job.updateOne({ _id: id }, { $set: { log: buffer.join("\n") } }).catch(() => {});
    }
  };

  const data: CheckinData = {
    lastname: job.lastname,
    ticket: job.ticket,
    flightnumber: job.flightnumber,
    flightdate: job.flightdate,
  };
  const full: FullCheckinData = { ...data, email: job.email || undefined };
  const pref: SeatPref = {
    columns: job.seatColumns?.length ? job.seatColumns : undefined,
    rowFrom: job.seatRowFrom ?? undefined,
    rowTo: job.seatRowTo ?? undefined,
  };

  // Скриншоты шагов — для отладки первого реального прогона
  const shotDir = `screenshots/run_${id}`;
  const shot = async (page: Page, name: string) => {
    try {
      fs.mkdirSync(shotDir, { recursive: true });
      await page.screenshot({ path: `${shotDir}/${name}.png`, fullPage: true });
    } catch {
      /* скриншот не критичен */
    }
  };

  // Шапка с данными брони для сообщения в Telegram
  const head =
    `Пассажир: <b>${esc(job.lastname)}</b>\n` +
    `Рейс: <b>${esc(job.flightnumber)}</b> • ${esc(job.flightdate)}`;

  try {
    // --- Основной путь: полный чек-ин через UI (Playwright) ---
    const res = await runFullCheckin(full, pref, log, shot);
    buffer.push(`[${ts()}] ${res.ok ? "Регистрация завершена." : "Регистрация не подтверждена."}`);
    await Job.updateOne(
      { _id: id },
      {
        $set: {
          status: res.ok ? "done" : "error",
          checkinUrl: res.checkinUrl,
          seats: res.seats,
          boardingPasses: res.boardingPasses,
          log: buffer.join("\n"),
          finishedAt: new Date(),
        },
      }
    );
    logLine(`✔ задание ${id} → ${res.ok ? "done" : "error"}`);

    if (res.ok) {
      const seatLine = res.seats.length ? `\nМеста: <b>${esc(res.seats.join(", "))}</b>` : "";
      const bp = res.boardingPasses.length
        ? "\n\n" + res.boardingPasses.map((u, i) => `🎫 Посадочный ${i + 1}: ${esc(u)}`).join("\n")
        : "";
      const title =
        res.note === "already-registered"
          ? "✅ <b>Уже зарегистрированы</b>"
          : "✅ <b>Регистрация пройдена</b>";
      await notifyTelegram(`${title}\n${head}${seatLine}${bp}`);
    } else {
      await notifyTelegram(
        `⚠️ <b>Регистрация не подтверждена</b>\n${head}\n\nБот прошёл шаги, но не увидел экран успеха. Проверь вручную.`
      );
    }
  } catch (eFull) {
    // --- Запасной путь: хотя бы дойти до экрана checkin ---
    await log(`Полный чек-ин не удался: ${String(eFull)}`);
    await log("Запасной путь: пробую дойти до страницы регистрации…");
    try {
      const fb = await runCheckin(data, log);
      buffer.push(`[${ts()}] Полный чек-ин не удался; дошли до checkin=${fb.ok}.`);
      await Job.updateOne(
        { _id: id },
        {
          $set: {
            status: "error",
            checkinUrl: fb.checkinUrl,
            log: buffer.join("\n"),
            finishedAt: new Date(),
          },
        }
      );
      await notifyTelegram(
        `⚠️ <b>Авторегистрация не завершилась</b>\n${head}\n\n` +
          `Бот не смог пройти все шаги (возможно, изменился сайт). ` +
          (fb.ok ? `Страница регистрации открыта — заверши вручную.` : `Проверь данные брони.`) +
          `\n\n<code>${esc(String(eFull)).slice(0, 300)}</code>`
      );
      logLine(`✔ задание ${id} → error (fallback)`);
    } catch (eFb) {
      buffer.push(`[${ts()}] ОШИБКА: ${String(eFb)}`);
      await Job.updateOne(
        { _id: id },
        { $set: { status: "error", log: buffer.join("\n"), finishedAt: new Date() } }
      );
      logLine(`✗ задание ${id} упало: ${String(eFb)}`);
      await notifyTelegram(
        `❌ <b>Ошибка регистрации</b>\n${head}\n\n<code>${esc(String(eFb)).slice(0, 500)}</code>`
      );
    }
  }
}

async function tick() {
  const job = await claimDueJob();
  if (job) await processJob(job);
}

async function main() {
  await connectDB();
  logLine(`worker запущен. Опрос каждые ${POLL_MS} мс. headless=${process.env.WORKER_HEADLESS !== "false"}`);
  logLine(`Telegram-уведомления: ${telegramConfigured() ? "включены" : "выключены (нет TELEGRAM_BOT_TOKEN/CHAT_ID)"}`);

  // Если воркер падал во время работы — «висящие» running старше 15 мин считаем ошибкой.
  await Job.updateMany(
    { status: "running", startedAt: { $lt: new Date(Date.now() - 15 * 60_000) } },
    { $set: { status: "error", finishedAt: new Date() } }
  ).catch(() => {});

  // Бесконечный цикл опроса. Один прогон за тик — задания обычно редкие.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      await tick();
    } catch (e) {
      logLine(`tick error: ${String(e)}`);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

main().catch((e) => {
  console.error("worker fatal:", e);
  process.exit(1);
});
