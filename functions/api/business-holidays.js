import {
  readBusinessHolidays,
  normalizeHolidays,
  removeHolidayRange,
  validHolidayDate
} from '../../lib/business-holidays.js';

function json(body, status = 200, publicRead = false) {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      ...(publicRead
        ? { 'Access-Control-Allow-Origin': '*' }
        : {})
    }
  });
}

export async function onRequestGet({ env }) {
  try {
    const settings = await readBusinessHolidays(env.DB);

    return json({
      schema: 1,
      revision: settings.revision,
      periods: settings.periods
    }, 200, true);
  } catch {
    return json({
      error: 'Betriebsurlaub kann gerade nicht geladen werden.'
    }, 503, true);
  }
}

export async function onRequestPost({ request, env }) {
  const origin = new URL(request.url).origin;

  if (
    request.headers.get('Origin') !== origin ||
    !request.headers.get('Content-Type')
      ?.startsWith('application/json')
  ) {
    return json({
      error: 'Bitte direkt in der Urlaubsverwaltung speichern.'
    }, 403);
  }

  try {
    const raw = await request.text();

    if (raw.length > 4096) {
      return json({ error: 'Anfrage zu groß.' }, 413);
    }

    const data = JSON.parse(raw);

    if (
      !env.ADMIN_PIN ||
      typeof data.pin !== 'string' ||
      data.pin.trim() !== String(env.ADMIN_PIN).trim()
    ) {
      return json({ error: 'Falsche Admin-PIN.' }, 401);
    }

    if (
      !['add', 'remove'].includes(data.action) ||
      !validHolidayDate(data.start) ||
      !validHolidayDate(data.end) ||
      data.end < data.start ||
      Date.parse(data.end) - Date.parse(data.start) >
        365 * 86400000 ||
      !Number.isSafeInteger(data.revision)
    ) {
      return json({
        error: 'Bitte gültige Urlaubstage auswählen.'
      }, 400);
    }

    const current = await readBusinessHolidays(env.DB);

    if (data.revision !== current.revision) {
      return json({
        error: 'Der Urlaub wurde inzwischen geändert. Bitte neu laden.'
      }, 409);
    }

    const periods = data.action === 'add'
      ? normalizeHolidays([
          ...current.periods,
          { start: data.start, end: data.end }
        ])
      : removeHolidayRange(
          current.periods,
          data.start,
          data.end
        );

    const saved = await env.DB.prepare(`
      UPDATE business_holiday_settings
      SET revision = revision + 1,
          periods_json = ?
      WHERE id = 1 AND revision = ?
      RETURNING revision
    `).bind(
      JSON.stringify(periods),
      current.revision
    ).first();

    if (!saved) {
      return json({
        error: 'Der Urlaub wurde inzwischen geändert. Bitte neu laden.'
      }, 409);
    }

    return json({
      success: true,
      revision: saved.revision,
      periods
    });
  } catch {
    return json({
      error: 'Betriebsurlaub konnte nicht gespeichert werden. Bitte neu laden.'
    }, 503);
  }
}
