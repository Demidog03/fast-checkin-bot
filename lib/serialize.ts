import type { JobDoc } from "@/lib/models/Job";
import type { JobDTO } from "@/lib/types";

// Превращает mongoose-документ в чистый JSON для отдачи во фронтенд.
export function toJobDTO(doc: JobDoc & { createdAt?: Date }): JobDTO {
  return {
    _id: String(doc._id),
    lastname: doc.lastname,
    ticket: doc.ticket,
    flightnumber: doc.flightnumber,
    flightdate: doc.flightdate,
    runAt: doc.runAt.toISOString(),
    email: doc.email ?? "",
    seatColumns: doc.seatColumns ?? [],
    seatRowFrom: doc.seatRowFrom ?? null,
    seatRowTo: doc.seatRowTo ?? null,
    status: doc.status,
    log: doc.log ?? "",
    checkinUrl: doc.checkinUrl ?? null,
    seats: doc.seats ?? [],
    boardingPasses: doc.boardingPasses ?? [],
    createdAt: doc.createdAt ? doc.createdAt.toISOString() : new Date(0).toISOString(),
    startedAt: doc.startedAt ? doc.startedAt.toISOString() : null,
    finishedAt: doc.finishedAt ? doc.finishedAt.toISOString() : null,
  };
}
