"use client";

import { useCallback, useEffect, useState } from "react";
import type { JobDTO, JobStatus } from "@/lib/types";

const STATUS_LABEL: Record<JobStatus, string> = {
  scheduled: "Запланировано",
  running: "Выполняется…",
  done: "Готово ✅",
  error: "Ошибка ⚠️",
  canceled: "Отменено",
};

const COLUMNS = ["A", "B", "C", "D", "E", "F"];
const WINDOW_COLS = new Set(["A", "F"]);
const AISLE_COLS = new Set(["C", "D"]);

const EMPTY = {
  lastname: "",
  ticket: "",
  flightnumber: "",
  flightdate: "",
  run_at: "",
  email: "",
  seatColumns: [] as string[],
  rowFrom: "",
  rowTo: "",
};

// Показываем момент в ЛОКАЛЬНОМ времени браузера (в базе он хранится в UTC).
function fmt(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function Home() {
  const [form, setForm] = useState(EMPTY);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const [jobs, setJobs] = useState<JobDTO[]>([]);
  const [open, setOpen] = useState<string | null>(null);

  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const toggleColumn = (c: string) =>
    setForm((f) => ({
      ...f,
      seatColumns: f.seatColumns.includes(c)
        ? f.seatColumns.filter((x) => x !== c)
        : [...f.seatColumns, c],
    }));

  const loadJobs = useCallback(async () => {
    try {
      const r = await fetch("/api/jobs", { cache: "no-store" });
      if (r.ok) setJobs(await r.json());
    } catch {
      /* тихо */
    }
  }, []);

  // SSE: одно постоянное соединение, сервер сам пушит обновления (push, не поллинг).
  // EventSource переподключается автоматически. Если SSE недоступен — разовый fetch.
  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource("/api/jobs/stream");
      es.onmessage = (e) => {
        try {
          setJobs(JSON.parse(e.data));
        } catch {
          /* пропускаем heartbeat/мусор */
        }
      };
      es.onerror = () => {
        // соединение разорвано — EventSource сам переподключится
      };
    } catch {
      loadJobs();
    }
    return () => es?.close();
  }, [loadJobs]);

  async function submit() {
    setErr("");
    setSaving(true);
    try {
      const r = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lastname: form.lastname,
          ticket: form.ticket,
          flightnumber: form.flightnumber,
          flightdate: form.flightdate,
          // datetime-local — это локальное время браузера; переводим в UTC-момент,
          // чтобы сервер (в т.ч. в облаке с UTC) понял его однозначно.
          runAt: form.run_at ? new Date(form.run_at).toISOString() : "",
          email: form.email,
          seatColumns: form.seatColumns,
          seatRowFrom: form.rowFrom ? Number(form.rowFrom) : null,
          seatRowTo: form.rowTo ? Number(form.rowTo) : null,
        }),
      });
      const data = await r.json();
      if (!r.ok) {
        setErr(data.error || "Ошибка");
        return;
      }
      setForm(EMPTY);
      loadJobs();
    } catch (e) {
      setErr("Сеть недоступна: " + String(e));
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    const r = await fetch(`/api/jobs/${id}`, { method: "DELETE" });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      alert(d.error || "Не удалось");
    }
    loadJobs();
  }

  return (
    <div className="wrap">
      <h1>fast-checkin-bot</h1>
      <p className="sub">Онлайн-регистрация Sunday Airlines по расписанию</p>

      <div className="card">
        <div className="field">
          <label>Фамилия (латиницей)</label>
          <input type="text" value={form.lastname} onChange={set("lastname")} placeholder="ZAKIROVA" />
        </div>
        <div className="field">
          <label>Номер документа / билета</label>
          <input type="text" value={form.ticket} onChange={set("ticket")} placeholder="N13952964" />
        </div>
        <div className="row">
          <div className="field">
            <label>Номер рейса</label>
            <input type="text" value={form.flightnumber} onChange={set("flightnumber")} placeholder="5374" />
          </div>
          <div className="field">
            <label>Дата вылета</label>
            <input type="text" value={form.flightdate} onChange={set("flightdate")} placeholder="17.06.2026" />
          </div>
        </div>
        <div className="field">
          <label>E-mail для посадочных талонов</label>
          <input type="text" value={form.email} onChange={set("email")} placeholder="you@example.com" />
        </div>
        <div className="field">
          <label>Когда запустить бота</label>
          <input type="datetime-local" value={form.run_at} onChange={set("run_at")} />
          <div className="hint">
            Регистрация открывается за 24 ч до вылета — поставь время чуть позже открытия.
          </div>
        </div>
        <label>Предпочтения мест (необязательно)</label>
        <div className="seat-cols">
          {COLUMNS.map((c) => (
            <button
              type="button"
              key={c}
              className={"seat-col" + (form.seatColumns.includes(c) ? " active" : "")}
              onClick={() => toggleColumn(c)}
              title={WINDOW_COLS.has(c) ? "у окна" : AISLE_COLS.has(c) ? "у прохода" : "середина"}
            >
              {c}
              <span className="seat-col-hint">
                {WINDOW_COLS.has(c) ? "окно" : AISLE_COLS.has(c) ? "проход" : "•"}
              </span>
            </button>
          ))}
        </div>
        <div className="row">
          <div className="field">
            <label>Ряд от</label>
            <input type="text" inputMode="numeric" value={form.rowFrom} onChange={set("rowFrom")} placeholder="10" />
          </div>
          <div className="field">
            <label>Ряд до</label>
            <input type="text" inputMode="numeric" value={form.rowTo} onChange={set("rowTo")} placeholder="15" />
          </div>
        </div>
        <div className="hint">
          Бот найдёт свободные места рядом друг с другом в выбранных колонках и рядах. Пусто = любые.
        </div>

        <div className="btns">
          <button className="primary" onClick={submit} disabled={saving}>
            {saving ? "Сохраняю…" : "Запланировать"}
          </button>
        </div>
        <div className="err">{err}</div>
      </div>

      <div className="jobs-title">Задания</div>
      {jobs.length === 0 && <div className="empty">Пока ничего не запланировано.</div>}

      {jobs.map((j) => (
        <div className="card" key={j._id}>
          <div className="job-head">
            <span className={"dot " + j.status} />
            <div>
              <div className="job-name">
                {j.lastname} · рейс {j.flightnumber}
              </div>
              <div className="job-meta">
                {STATUS_LABEL[j.status]} · запуск {fmt(j.runAt)}
              </div>
            </div>
            <div className="job-actions">
              <button className="mini" onClick={() => setOpen(open === j._id ? null : j._id)}>
                {open === j._id ? "Скрыть" : "Лог"}
              </button>
              <button className="mini danger" onClick={() => remove(j._id)}>
                {j.status === "scheduled" ? "Отменить" : "Удалить"}
              </button>
            </div>
          </div>

          {open === j._id && (
            <>
              {j.seats?.length > 0 && (
                <div className="seats-line">Места: {j.seats.join(", ")}</div>
              )}
              {j.boardingPasses?.length > 0 &&
                j.boardingPasses.map((bp, i) => (
                  <div key={i} style={{ marginTop: 8 }}>
                    <a className="link" href={bp} target="_blank" rel="noreferrer">
                      Посадочный {j.boardingPasses.length > 1 ? i + 1 : ""} →
                    </a>
                  </div>
                ))}
              {j.checkinUrl && (
                <div style={{ marginTop: 10 }}>
                  <a className="link" href={j.checkinUrl} target="_blank" rel="noreferrer">
                    {j.checkinUrl}
                  </a>
                </div>
              )}
              <pre className="log">{j.log?.trim() ? j.log : "—"}</pre>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
