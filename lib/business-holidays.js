export const initialHoliday = {
  start: '2026-12-28',
  end: '2027-01-07'
};

export function validHolidayDate(value) {
  return typeof value === 'string' &&
    /^20\d{2}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value + 'T12:00Z')) &&
    new Date(value + 'T12:00Z').toISOString().slice(0, 10) === value;
}

function nextDay(date, offset = 1) {
  return new Date(
    Date.parse(date + 'T12:00Z') + offset * 86400000
  ).toISOString().slice(0, 10);
}

export function normalizeHolidays(periods) {
  if (
    !Array.isArray(periods) ||
    periods.length > 500 ||
    periods.some(period =>
      !period ||
      !validHolidayDate(period.start) ||
      !validHolidayDate(period.end) ||
      period.end < period.start
    )
  ) {
    throw new Error('Ungültiger Urlaubszeitraum.');
  }

  const sorted = periods
    .map(({ start, end }) => ({ start, end }))
    .sort((a, b) => a.start.localeCompare(b.start));

  const merged = [];

  for (const period of sorted) {
    const previous = merged.at(-1);

    if (previous && period.start <= nextDay(previous.end)) {
      if (period.end > previous.end) {
        previous.end = period.end;
      }
    } else {
      merged.push(period);
    }
  }

  return merged;
}

export function removeHolidayRange(periods, start, end) {
  const result = [];

  for (const period of periods) {
    if (period.end < start || period.start > end) {
      result.push(period);
    } else {
      if (period.start < start) {
        result.push({
          start: period.start,
          end: nextDay(start, -1)
        });
      }

      if (period.end > end) {
        result.push({
          start: nextDay(end),
          end: period.end
        });
      }
    }
  }

  return result;
}

export async function readBusinessHolidays(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS business_holiday_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      revision INTEGER NOT NULL,
      periods_json TEXT NOT NULL
    )
  `).run();

  let settings = await db.prepare(`
    SELECT revision, periods_json
    FROM business_holiday_settings
    WHERE id = 1
  `).first();

  if (!settings) {
    const old = await db.prepare(`
      SELECT date
      FROM closed_days
      WHERE reason IN ('Urlaub', 'Betriebsurlaub')
      ORDER BY date
    `).all();

    const periods = normalizeHolidays([
      initialHoliday,
      ...(old.results || []).map(row => ({
        start: row.date,
        end: row.date
      }))
    ]);

    await db.prepare(`
      INSERT OR IGNORE INTO business_holiday_settings
        (id, revision, periods_json)
      VALUES (1, 0, ?)
    `).bind(JSON.stringify(periods)).run();

    settings = await db.prepare(`
      SELECT revision, periods_json
      FROM business_holiday_settings
      WHERE id = 1
    `).first();
  }

  return {
    revision: settings.revision,
    periods: normalizeHolidays(
      JSON.parse(settings.periods_json)
    )
  };
}

export function holidayForDate(settings, date) {
  return settings.periods.find(period =>
    period.start <= date && period.end >= date
  );
}
