import dns from "node:dns";
import mongoose from "mongoose";

// Кэшируем подключение между hot-reload'ами в dev и между вызовами роутов.
// Иначе Next.js плодит десятки соединений к Atlas.

const MONGODB_URI = process.env.MONGODB_URI;

// Строки mongodb+srv:// требуют DNS SRV-запросов. Некоторые локальные/ISP/VPN
// DNS их отклоняют (querySrv ECONNREFUSED). Принудительно используем публичный
// резолвер для SRV-строк. Переопределить можно через DNS_SERVERS (через запятую).
function ensureSrvDns() {
  if (!MONGODB_URI?.startsWith("mongodb+srv://")) return;
  const custom = process.env.DNS_SERVERS?.split(",").map((s) => s.trim()).filter(Boolean);
  dns.setServers(custom?.length ? custom : ["1.1.1.1", "8.8.8.8"]);
}

interface MongooseCache {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
}

declare global {
  // eslint-disable-next-line no-var
  var _mongoose: MongooseCache | undefined;
}

const cached: MongooseCache = global._mongoose ?? { conn: null, promise: null };
global._mongoose = cached;

export async function connectDB(): Promise<typeof mongoose> {
  if (!MONGODB_URI) {
    throw new Error(
      "Не задан MONGODB_URI. Создай .env на основе .env.example и впиши строку из MongoDB Atlas."
    );
  }
  if (cached.conn) return cached.conn;

  ensureSrvDns();

  if (!cached.promise) {
    cached.promise = mongoose.connect(MONGODB_URI, {
      // имя БД берётся из строки подключения
      bufferCommands: false,
      serverSelectionTimeoutMS: 10000,
    });
  }
  try {
    cached.conn = await cached.promise;
  } catch (e) {
    // Сбрасываем промис, иначе провалившаяся попытка «залипает» навсегда
    // и приложение больше не пробует переподключиться.
    cached.promise = null;
    throw e;
  }
  return cached.conn;
}
