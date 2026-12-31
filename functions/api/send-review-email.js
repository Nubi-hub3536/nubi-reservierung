import {
  reportOperationFailure,
  flushOperationsAlerts
} from "../../lib/operations-alerts.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8"
    }
  });
}

async function sendEmail(
  env,
  to,
  subject,
  html,
  idempotencyKey
) {
  if (!env.RESEND_API_KEY) {
    throw new Error("RESEND_API_KEY fehlt.");
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      ...(idempotencyKey
        ? { "Idempotency-Key": idempotencyKey }
        : {}),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: "Nubi Mainz <reservierung@nubimainz.de>",
      to: [to],
      subject,
      html
    })
  });

  if (!response.ok) {
    throw new Error(
      `E-Mail konnte nicht gesendet werden: ${response.status}`
    );
  }
}

export async function onRequestGet(context) {
  const { env } = context;

  try {
    try {
      await env.DB
        .prepare(`
          ALTER TABLE bookings
          ADD COLUMN review_email_sent INTEGER DEFAULT 0
        `)
        .run();
    } catch (_) {}

    let thanksFailed = 0;
    let reminderSent = 0;
    let reminderFailed = 0;
    const now = new Date();

    const formatter = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Europe/Berlin",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });

    const berlinNow = formatter.format(now);
    const [today, currentTime] = berlinNow.split(" ");

    const tomorrow = new Date(
      Date.parse(`${today}T00:00:00Z`) + 86400000
    ).toISOString().slice(0, 10);

    const reminderBookings = await env.DB
      .prepare(`
        SELECT id, email, date, time
        FROM bookings
        WHERE status = 'Bestätigt'
          AND reminder_sent_at IS NULL
          AND email IS NOT NULL
          AND email != ''
          AND date BETWEEN ? AND ?
      `)
      .bind(today, tomorrow)
      .all();

    const berlinOffset = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Berlin",
      timeZoneName: "longOffset"
    });

    for (const booking of reminderBookings.results || []) {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(booking.date) ||
        !/^\d{2}:\d{2}$/.test(booking.time)
      ) {
        continue;
      }

      const localTime = `${booking.date}T${booking.time}:00`;

      const offset = berlinOffset
        .formatToParts(new Date(`${localTime}Z`))
        .find(part => part.type === "timeZoneName")
        .value.replace("GMT", "");

      const start = Date.parse(`${localTime}${offset}`);

      const hoursUntil =
        (start - now.getTime()) / 3600000;

      if (!(hoursUntil > 0 && hoursUntil <= 24)) {
        continue;
      }

      const confirmed = await env.DB
        .prepare(`
          SELECT id
          FROM bookings
          WHERE id = ?
            AND status = 'Bestätigt'
            AND reminder_sent_at IS NULL
        `)
        .bind(booking.id)
        .first();

      if (!confirmed) continue;

      const [year, month, day] = booking.date.split("-");

      try {
        await sendEmail(
          env,
          booking.email,
          "Erinnerung an deinen Termin bei Nubi Mainz",
          `
            <p>Wir freuen uns auf deinen Besuch bei Nubi Mainz!</p>
            <p>
              <strong>Dein Termin:</strong>
              ${day}.${month}.${year} um ${booking.time} Uhr.
            </p>
          `,
          `nubi-reminder/${booking.id}`
        );

        await env.DB
          .prepare(`
            UPDATE bookings
            SET reminder_sent_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND reminder_sent_at IS NULL
          `)
          .bind(booking.id)
          .run();

        reminderSent++;
      } catch {
        reminderFailed++;

        await reportOperationFailure(
          env,
          "reminder-mail"
        );

        console.error(
          "NUBI-Terminerinnerung konnte nicht abgeschlossen werden."
        );
      }
    }

    await env.DB
      .prepare(`
        CREATE TABLE IF NOT EXISTS review_email_state (
          key TEXT PRIMARY KEY,
          value TEXT
        )
      `)
      .run();

    const reviewState = await env.DB
      .prepare(`
        SELECT value
        FROM review_email_state
        WHERE key = 'initialized'
        LIMIT 1
      `)
      .first();

    if (!reviewState) {
      await env.DB
        .prepare(`
          UPDATE bookings
          SET review_email_sent = 1
          WHERE (date || ' ' || time) <= ?
        `)
        .bind(`${today} ${currentTime}`)
        .run();

      await env.DB
        .prepare(`
          INSERT OR IGNORE INTO review_email_state (
            key,
            value
          )
          VALUES ('initialized', CURRENT_TIMESTAMP)
        `)
        .run();
    }

    const result = await env.DB
      .prepare(`
        SELECT
          id,
          name,
          email,
          date,
          time,
          status,
          review_consent,
          COALESCE(review_email_sent, 0) AS review_email_sent
        FROM bookings
        WHERE status = 'Bestätigt'
          AND COALESCE(review_email_sent, 0) = 0
          AND email IS NOT NULL
          AND email != ''
          AND date <= ?
      `)
      .bind(today)
      .all();

    let sent = 0;

    for (const booking of result.results || []) {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(booking.date) ||
        !/^\d{2}:\d{2}$/.test(booking.time)
      ) {
        continue;
      }

      const localTime = `${booking.date}T${booking.time}:00`;

      const offset = berlinOffset
        .formatToParts(new Date(`${localTime}Z`))
        .find(part => part.type === "timeZoneName")
        .value.replace("GMT", "");

      // 90 Minuten Termin plus 6 Stunden Wartezeit.
      const sendAfter =
        Date.parse(`${localTime}${offset}`) +
        (90 + 360) * 60000;

      if (now.getTime() < sendAfter) continue;

      const currentBooking = await env.DB
        .prepare(`
          SELECT
            status,
            review_consent,
            COALESCE(review_email_sent, 0) AS review_email_sent
          FROM bookings
          WHERE id = ?
        `)
        .bind(booking.id)
        .first();

      if (
        !currentBooking ||
        currentBooking.status !== "Bestätigt" ||
        currentBooking.review_email_sent
      ) {
        continue;
      }

      booking.review_consent = currentBooking.review_consent;

      const customerHtml = `
        <div style="
          font-family:Arial,sans-serif;
          max-width:600px;
          margin:auto;
          color:#333;
        ">
          <h2>Danke für deinen Besuch bei Nubi Mainz 💕</h2>

          <p>Hallo ${booking.name || ""},</p>

          <p>
            schön, dass du heute bei uns warst! 💕
            Wir hoffen, du hattest eine tolle kreative Zeit bei Nubi Mainz
            und ganz viel Freude an deinem selbst gestalteten Unikat. ✨
          </p>

          <p>
            <strong>So trocknet dein Unikat am besten</strong><br>
            Wenn du dein Unikat mit Sahnekleber gestaltet hast, braucht der Kleber
            mindestens zwei Tage (48 Stunden) zum Trocknen. Lass den Deckel der
            Verpackung in dieser Zeit zu Hause offen, damit der Kleber gut trocknen kann.
          </p>

          <p>
            Prüfe vor dem ersten Gebrauch, ob der Kleber vollständig trocken ist.
            Ist er noch weich oder klebrig, lass den Deckel noch ein paar Tage offen
            und prüfe danach erneut.
          </p>

          ${
            booking.review_consent === "yes"
              ? `
                <p>
                  Wenn es dir bei uns gefallen hat, würden wir uns sehr über
                  eine Google-Bewertung freuen.
                  Deine Bewertung hilft uns als kleinem Laden sehr und hilft
                  auch anderen, Nubi Mainz zu entdecken. 🌸
                </p>

                <p style="text-align:center;margin:30px 0;">
                  <a
                    href="https://maps.app.goo.gl/eJL4PHc9SXE62P1J9?g_st=aw"
                    style="
                      display:inline-block;
                      background:#f3b6d2;
                      color:#222;
                      text-decoration:none;
                      padding:14px 22px;
                      border-radius:12px;
                      font-weight:bold;
                    "
                  >
                    ⭐ Nubi Mainz auf Google bewerten
                  </a>
                </p>
              `
              : ""
          }

          <p>
            Vielen Dank für deinen Besuch und hoffentlich bis ganz bald! 🎀
          </p>

          <p>Dein Nubi-Mainz-Team 💕</p>
        </div>
      `;

      try {
        await sendEmail(
          env,
          booking.email,
          "Danke für deinen Besuch bei Nubi Mainz 💕",
          customerHtml,
          `nubi-thanks/${booking.id}`
        );
      } catch {
        thanksFailed++;

        await reportOperationFailure(
          env,
          "thanks-mail"
        );

        continue;
      }

      await env.DB
        .prepare(`
          UPDATE bookings
          SET review_email_sent = 1
          WHERE id = ?
        `)
        .bind(booking.id)
        .run();

      sent++;
    }

    const alerts = await flushOperationsAlerts(env);

    const failures =
      reminderFailed +
      thanksFailed +
      alerts.failed;

    return json(
      {
        success: failures === 0,
        sent,
        reminders_sent: reminderSent,
        reminders_failed: reminderFailed,
        thanks_failed: thanksFailed,
        alerts_failed: alerts.failed
      },
      failures ? 503 : 200
    );
  } catch (error) {
    await reportOperationFailure(env, "mail-job");

    console.error(error);

    return json(
      {
        success: false,
        error: error?.message || String(error)
      },
      500
    );
  }
}
