import { connectDB } from "@/lib/db";
import { Job } from "@/lib/models/Job";
import { toJobDTO } from "@/lib/serialize";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// SSE-поток списка заданий. Вместо поллинга клиент держит одно соединение,
// а сервер пушит свежий список при любом изменении (через MongoDB change stream).
export async function GET(req: Request) {
  await connectDB();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          /* поток уже закрыт */
        }
      };
      const sendJobs = async () => {
        const docs = await Job.find().sort({ createdAt: -1 }).limit(100).lean();
        safeEnqueue(`data: ${JSON.stringify(docs.map((d) => toJobDTO(d as never)))}\n\n`);
      };

      // начальный снимок
      await sendJobs();

      // change stream: на любое изменение в коллекции — пушим свежий список
      const cs = Job.watch([], { fullDocument: "updateLookup" });
      cs.on("change", () => {
        sendJobs().catch(() => {});
      });
      cs.on("error", () => {
        // если change stream упал — клиент переподключится и получит снимок заново
        close();
      });

      // heartbeat, чтобы соединение не закрыли прокси
      const hb = setInterval(() => safeEnqueue(`: ping\n\n`), 25000);

      function close() {
        if (closed) return;
        closed = true;
        clearInterval(hb);
        cs.close().catch(() => {});
        try {
          controller.close();
        } catch {
          /* уже закрыт */
        }
      }

      // закрытие вкладки/навигация
      req.signal.addEventListener("abort", close);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
