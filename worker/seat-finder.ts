// Выбор свободных мест по предпочтениям пользователя.
//
// Логика не зависит от того, откуда взяты данные карты мест (DOM-скрейп или JSON
// get-seat-map) — на вход идёт нормализованный список ячеек. Это позволяет
// тестировать алгоритм оффлайн на реальных данных из HAR.

export interface SeatCell {
  seat: string; // "12F"
  row: number; // 12
  letter: string; // "F"
  free: boolean; // доступно и бесплатно
  window: boolean;
  aisle: boolean;
  restriction: string; // "N" | "A" | "R"
  blockId: string; // "12-0" — ряд+блок (блоки разделены проходом)
}

export interface SeatPref {
  columns?: string[]; // предпочитаемые буквы, напр. ["E","F"]; пусто = любые
  rowFrom?: number; // диапазон рядов; пусто = любой
  rowTo?: number;
  avoidRestricted?: boolean; // не брать restriction==="R" (аварийные и т.п.), по умолчанию true
}

export interface SeatPick {
  seats: string[]; // выбранные места по порядку пассажиров
  strategy:
    | "prefs" // всё по предпочтениям (колонки+ряды), места рядом
    | "range" // в диапазоне рядов, рядом, но колонки не совпали
    | "adjacent" // просто рядом, где нашлось
    | "scattered" // рядом не нашлось — отдельные свободные места
    | "none";
}

// --- Нормализация сырой карты мест (результат get-seat-map) ----------------
// segment → плоский список ячеек мест с проставленными blockId.
export function normalizeSeatMap(result: any): { segmentId: number; seats: SeatCell[] }[] {
  const segments = result?.segments ?? [];
  return segments.map((seg: any) => {
    const seats: SeatCell[] = [];
    for (const cabin of seg.cabins ?? []) {
      for (const row of cabin.rows ?? []) {
        const rowNum = Number(row.number);
        if (!Number.isFinite(rowNum)) continue;
        let block = 0;
        let pendingGap = false;
        for (const c of row.cells ?? []) {
          const isSeat = c.type === "S" && c.letter;
          if (!isSeat) {
            pendingGap = true; // проход/пустая ячейка — разрыв между блоками
            continue;
          }
          if (pendingGap) {
            block++;
            pendingGap = false;
          }
          const props = String(c.props || "");
          const priceFree = !c.price || c.price === "0" || c.price === "";
          seats.push({
            seat: c.freetext || `${row.number}${c.letter}`,
            row: rowNum,
            letter: c.letter,
            free: c.available === "Y" && priceFree,
            window: /window/.test(props),
            aisle: /aisle/.test(props),
            restriction: c.restriction || "N",
            blockId: `${rowNum}-${block}`,
          });
        }
      }
    }
    return { segmentId: Number(seg.segment_id) || 0, seats };
  });
}

// --- Поиск N мест рядом друг с другом -------------------------------------
function inRange(s: SeatCell, pref: SeatPref): boolean {
  if (pref.rowFrom != null && s.row < pref.rowFrom) return false;
  if (pref.rowTo != null && s.row > pref.rowTo) return false;
  return true;
}

function bookable(s: SeatCell, pref: SeatPref): boolean {
  if (!s.free) return false;
  if (pref.avoidRestricted !== false && s.restriction === "R") return false;
  return true;
}

// Все окна из N подряд идущих мест внутри одного блока (= места рядом).
function adjacentWindows(seats: SeatCell[], count: number, pref: SeatPref): SeatCell[][] {
  const byBlock = new Map<string, SeatCell[]>();
  for (const s of seats) {
    if (!byBlock.has(s.blockId)) byBlock.set(s.blockId, []);
    byBlock.get(s.blockId)!.push(s);
  }
  const out: SeatCell[][] = [];
  for (const block of byBlock.values()) {
    block.sort((a, b) => a.letter.localeCompare(b.letter));
    for (let i = 0; i + count <= block.length; i++) {
      const w = block.slice(i, i + count);
      if (w.every((s) => bookable(s, pref))) out.push(w);
    }
  }
  return out;
}

// Сколько мест попадает в предпочитаемые колонки.
function colMatches(w: SeatCell[], cols?: string[]): number {
  if (!cols || !cols.length) return 0;
  const set = new Set(cols.map((c) => c.toUpperCase()));
  return w.filter((s) => set.has(s.letter.toUpperCase())).length;
}

// Выбор лучшего окна: больше совпадений по колонкам, затем меньший номер ряда.
function pickBest(windows: SeatCell[][], cols?: string[]): SeatCell[] | null {
  if (!windows.length) return null;
  return windows.slice().sort((a, b) => {
    const dm = colMatches(b, cols) - colMatches(a, cols);
    if (dm) return dm;
    return a[0].row - b[0].row;
  })[0];
}

// Основная функция: найти места для count пассажиров с учётом предпочтений.
// Деградация: prefs → range → adjacent → scattered.
export function findSeats(seats: SeatCell[], count: number, pref: SeatPref): SeatPick {
  if (count <= 0) return { seats: [], strategy: "none" };
  const cols = pref.columns?.length ? pref.columns.map((c) => c.toUpperCase()) : undefined;

  // 1) В диапазоне рядов И в нужных колонках, рядом
  if (cols) {
    const inCols = seats.filter((s) => inRange(s, pref) && cols.includes(s.letter.toUpperCase()));
    const best = pickBest(adjacentWindows(inCols, count, pref), cols);
    if (best) return { seats: best.map((s) => s.seat), strategy: "prefs" };
  }

  // 2) В диапазоне рядов, рядом (колонки как бонус при выборе)
  const inR = seats.filter((s) => inRange(s, pref));
  let best = pickBest(adjacentWindows(inR, count, pref), cols);
  if (best) return { seats: best.map((s) => s.seat), strategy: "range" };

  // 3) Где угодно, лишь бы рядом
  best = pickBest(adjacentWindows(seats, count, { avoidRestricted: pref.avoidRestricted }), cols);
  if (best) return { seats: best.map((s) => s.seat), strategy: "adjacent" };

  // 4) Рядом не нашлось — берём любые свободные по отдельности
  const free = seats
    .filter((s) => bookable(s, pref))
    .sort((a, b) => colMatches([b], cols) - colMatches([a], cols) || a.row - b.row);
  if (free.length >= count) {
    return { seats: free.slice(0, count).map((s) => s.seat), strategy: "scattered" };
  }

  return { seats: [], strategy: "none" };
}
