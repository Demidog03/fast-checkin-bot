// Отправка уведомлений в Telegram через Bot API (только исходящие сообщения).
// Нужны переменные окружения TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID.

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

export function telegramConfigured(): boolean {
  return Boolean(TOKEN && CHAT_ID);
}

// Экранирование под parse_mode=HTML
export function esc(s: unknown): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export async function notifyTelegram(text: string): Promise<void> {
  if (!TOKEN || !CHAT_ID) return; // не настроено — тихо пропускаем
  try {
    const res = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: CHAT_ID,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.log(`[telegram] не отправлено: ${res.status} ${body}`);
    }
  } catch (e) {
    console.log(`[telegram] ошибка отправки: ${String(e)}`);
  }
}
