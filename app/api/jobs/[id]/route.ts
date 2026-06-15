import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/lib/db";
import { Job } from "@/lib/models/Job";
import { toJobDTO } from "@/lib/serialize";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function badId() {
  return NextResponse.json({ error: "Некорректный id." }, { status: 400 });
}

// GET /api/jobs/:id — одно задание (для live-обновления лога).
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  if (!mongoose.isValidObjectId(params.id)) return badId();
  await connectDB();
  const doc = await Job.findById(params.id).lean();
  if (!doc) return NextResponse.json({ error: "Не найдено." }, { status: 404 });
  return NextResponse.json(toJobDTO(doc as never));
}

// DELETE /api/jobs/:id — отменить (если ещё не запущено) или удалить запись.
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  if (!mongoose.isValidObjectId(params.id)) return badId();
  await connectDB();

  const doc = await Job.findById(params.id);
  if (!doc) return NextResponse.json({ error: "Не найдено." }, { status: 404 });

  if (doc.status === "scheduled") {
    // ещё не сработало — помечаем отменённым, воркер его не возьмёт
    doc.status = "canceled";
    doc.finishedAt = new Date();
    await doc.save();
    return NextResponse.json(toJobDTO(doc.toObject() as never));
  }

  if (doc.status === "running") {
    return NextResponse.json(
      { error: "Задание уже выполняется — дождись завершения." },
      { status: 409 }
    );
  }

  // завершённое/ошибочное/отменённое — просто удаляем запись
  await doc.deleteOne();
  return NextResponse.json({ ok: true, deleted: true });
}
