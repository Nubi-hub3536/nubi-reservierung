import {
  readBusinessHolidays
} from '../../lib/business-holidays.js';

import {
  onRequestPost as saveHoliday
} from './business-holidays.js';

async function updateRange({ request, env }, action) {
  const origin = new URL(request.url).origin;

  if (request.headers.get('Origin') !== origin) {
    return Response.json({
      error: 'Bitte direkt in der Terminverwaltung speichern.'
    }, { status: 403 });
  }

  try {
    const data = action === 'add'
      ? await request.json()
      : Object.fromEntries(
          new URL(request.url).searchParams
        );

    if (
      !env.ADMIN_PIN ||
      String(data.pin || '').trim() !==
        String(env.ADMIN_PIN).trim()
    ) {
      return Response.json({
        error: 'Falsche Admin-PIN.'
      }, { status: 401 });
    }

    const settings = await readBusinessHolidays(env.DB);

    const response = await saveHoliday({
      env,
      request: new Request(
        new URL('/api/business-holidays', request.url),
        {
          method: 'POST',
          headers: {
            Origin: origin,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            pin: String(data.pin).trim(),
            action,
            start: data.startDate,
            end: data.endDate,
            revision: settings.revision
          })
        }
      )
    });

    if (!response.ok) return response;

    const result = await response.json();

    const count =
      (Date.parse(data.endDate) -
        Date.parse(data.startDate)) / 86400000 + 1;

    return Response.json({
      ...result,
      count,
      message: action === 'add'
        ? 'Betriebsurlaub gespeichert.'
        : 'Betriebsurlaub entfernt.'
    }, {
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  } catch {
    return Response.json({
      error: 'Betriebsurlaub konnte nicht gespeichert werden.'
    }, { status: 503 });
  }
}

export const onRequestPost = context =>
  updateRange(context, 'add');

export const onRequestDelete = context =>
  updateRange(context, 'remove');
