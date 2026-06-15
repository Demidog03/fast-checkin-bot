// Общие типы, которые используют и Next.js, и воркер.

export type JobStatus =
  | "scheduled" // запланировано, ждёт времени запуска
  | "running" // воркер выполняет прямо сейчас
  | "done" // успешно дошли до checkin
  | "error" // упало с ошибкой
  | "canceled"; // отменено пользователем

export interface JobInput {
  lastname: string;
  ticket: string;
  flightnumber: string;
  flightdate: string; // формат ДД.ММ.ГГГГ, как ждёт сайт
  runAt: string; // ISO-строка времени запуска
  email?: string; // куда отправить посадочные талоны
  // Предпочтения мест (всё опционально; пусто = любое):
  seatColumns?: string[]; // буквы колонок, напр. ["E","F"]
  seatRowFrom?: number | null; // диапазон рядов
  seatRowTo?: number | null;
}

export interface JobDTO extends Omit<JobInput, "runAt"> {
  _id: string;
  runAt: string;
  email: string;
  seatColumns: string[];
  seatRowFrom: number | null;
  seatRowTo: number | null;
  status: JobStatus;
  log: string;
  checkinUrl?: string | null;
  seats: string[]; // назначенные места после регистрации
  boardingPasses: string[]; // ссылки на посадочные
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
}
