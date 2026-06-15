import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Job } from "@/lib/models/Job";
import { toJobDTO } from "@/lib/serialize";
import type { JobInput } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/jobs — список заданий, новые сверху.
export async function GET() {
  await connectDB();
  const docs = await Job.find().sort({ createdAt: -1 }).limit(100).lean();
  return NextResponse.json(docs.map((d) => toJobDTO(d as never)));
}

// POST /api/jobs — создать задание.
export async function POST(req: Request) {
  let body: Partial<JobInput>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON." }, { status: 400 });
  }

  const lastname = String(body.lastname ?? "").trim();
  const ticket = String(body.ticket ?? "").trim();
  const flightnumber = String(body.flightnumber ?? "").trim();
  const flightdate = String(body.flightdate ?? "").trim();

  for (const [key, val] of Object.entries({ lastname, ticket, flightnumber, flightdate })) {
    if (!val) return NextResponse.json({ error: `Не заполнено поле «${key}».` }, { status: 400 });
  }

  const email = String(body.email ?? "").trim();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: "Некорректный e-mail." }, { status: 400 });
  }

  // Предпочтения мест (опционально)
  const seatColumns = Array.isArray(body.seatColumns)
    ? body.seatColumns
        .map((c) => String(c).trim().toUpperCase())
        .filter((c) => /^[A-K]$/.test(c))
    : [];
  const toRow = (v: unknown) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 && n <= 99 ? n : null;
  };
  const seatRowFrom = toRow(body.seatRowFrom);
  const seatRowTo = toRow(body.seatRowTo);
  if (seatRowFrom != null && seatRowTo != null && seatRowFrom > seatRowTo) {
    return NextResponse.json({ error: "Диапазон рядов задан наоборот (от > до)." }, { status: 400 });
  }

  const runAtRaw = String(body.runAt ?? "").trim();
  if (!runAtRaw) {
    return NextResponse.json({ error: "Не указано время запуска." }, { status: 400 });
  }
  const runAt = new Date(runAtRaw);
  if (Number.isNaN(runAt.getTime())) {
    return NextResponse.json({ error: "Неверный формат времени." }, { status: 400 });
  }
  if (runAt.getTime() < Date.now() - 60_000) {
    return NextResponse.json({ error: "Выбранное время уже прошло." }, { status: 400 });
  }

  await connectDB();
  const doc = await Job.create({
    lastname,
    ticket,
    flightnumber,
    flightdate,
    runAt,
    email,
    seatColumns,
    seatRowFrom,
    seatRowTo,
    status: "scheduled",
  });

  return NextResponse.json(toJobDTO(doc.toObject() as never), { status: 201 });
}
