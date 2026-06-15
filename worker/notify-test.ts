import "dotenv/config";
import { notifyTelegram, telegramConfigured } from "./telegram";

// Проверка Telegram-уведомлений: npm run notify:test
(async () => {
  if (!telegramConfigured()) {
    console.log("❌ Не заданы TELEGRAM_BOT_TOKEN и/или TELEGRAM_CHAT_ID в .env");
    process.exit(1);
  }
  await notifyTelegram("🤖 <b>fast-checkin-bot</b>\nТестовое сообщение — уведомления работают.");
  console.log("Отправлено. Проверь чат в Telegram.");
  process.exit(0);
})();
