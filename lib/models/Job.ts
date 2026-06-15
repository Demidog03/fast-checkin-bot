import mongoose, { Schema, model, models, type InferSchemaType } from "mongoose";

const JobSchema = new Schema(
  {
    lastname: { type: String, required: true, trim: true },
    ticket: { type: String, required: true, trim: true },
    flightnumber: { type: String, required: true, trim: true },
    flightdate: { type: String, required: true, trim: true }, // ДД.ММ.ГГГГ
    runAt: { type: Date, required: true },
    email: { type: String, default: "", trim: true }, // для посадочных талонов

    // Предпочтения мест
    seatColumns: { type: [String], default: [] }, // ["E","F"]
    seatRowFrom: { type: Number, default: null },
    seatRowTo: { type: Number, default: null },

    status: {
      type: String,
      enum: ["scheduled", "running", "done", "error", "canceled"],
      default: "scheduled",
      index: true,
    },
    log: { type: String, default: "" },
    checkinUrl: { type: String, default: null },
    seats: { type: [String], default: [] }, // назначенные места
    boardingPasses: { type: [String], default: [] }, // ссылки на посадочные

    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// Воркер ищет задания, которым «пора»: status=scheduled и runAt<=now.
JobSchema.index({ status: 1, runAt: 1 });

export type JobDoc = InferSchemaType<typeof JobSchema> & { _id: mongoose.Types.ObjectId };

// models.Job переиспользуем, чтобы не переопределять модель при hot-reload.
export const Job = (models.Job as mongoose.Model<JobDoc>) || model<JobDoc>("Job", JobSchema);
