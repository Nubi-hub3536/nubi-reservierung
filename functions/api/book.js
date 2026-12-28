import { reportOperationFailure } from "../../lib/operations-alerts.js";import {
  readBusinessHolidays,
  holidayForDate
} from "../../lib/business-holidays.js";

import { getRlpHoliday } from "../../lib/holidays.js";
import { syncNubiCalendar } from "../../lib/nubi-calendar-sync.js";

const DEFAULT_CAPACITY = 8;
const MAX_CAPACITY = 30;

const NORMAL_TIMES = {
  Montag: ["13:00", "15:00", "17:00"],
  Dienstag: ["13:00", "15:00", "17:00"],
  Mittwoch: ["13:00", "15:00", "17:00"],
  Donnerstag: ["13:00", "15:00", "17:00"],
  Freitag: ["13:00", "15:00", "17:00"],
  Samstag: ["11:00", "13:00", "15:00", "17:00"],
  Sonntag: []
};

const FROM = "Nubi Mainz <reservierung@nubimainz.de>";
const OWNER_EMAIL = "nubimainz@gmail.com";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

async function sendEmail(env, to, subject, html, category) {
  try {
    if (!env.RESEND_API_KEY) {
      throw new Error("Mailkonfiguration fehlt.");
    }

    const response = await fetch(
      "https://api.resend.com/emails",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: FROM,
          to: [to],
          subject,
          html
        }),
        signal: AbortSignal.timeout(10000)
      }
    );

    if (!response.ok) {
      throw new Error("Mail nicht angenommen.");
    }

    return true;
  } catch {
    await reportOperationFailure(env, category);
    return false;
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    if (!env.DB) {
      return json(
        { error: "D1-Datenbank nicht verbunden." },
        500
      );
    }

    const body = await request.json();

    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim();
    const phone = String(body.phone || "").trim();
    const date = String(body.date || "").trim();
    const time = String(body.time || "").trim();
    const persons = Number(body.persons);
    const note = String(body.note || "").trim();

    const cashConfirmed =
      body.cashConfirmed === true ||
      body.cash_confirmed === true;

    const phoneChecked =
      body.phoneChecked === true ||
      body.phone_checked === true;

    const safetyConfirmed =
      body.safetyConfirmed === true ||
      body.safety_confirmed === true;

    if (
      !name ||
      !email ||
      !date ||
      !time ||
      !Number.isInteger(persons) ||
      persons < 1 ||
      persons > MAX_CAPACITY
    ) {
      return json(
        { error: "Bitte alle Pflichtfelder korrekt ausfüllen." },
        400
      );
    }

    if (!safetyConfirmed) {
      return json(
        { error: "Bitte alle Pflichtbestätigungen akzeptieren." },
        400
      );
    }

    // Vergangene Termine nach Mainzer Ortszeit sperren.
    const jetzt = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Berlin",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
      })
        .formatToParts(new Date())
        .map(part => [part.type, part.value])
    );

    const heute = `${jetzt.year}-${jetzt.month}-${jetzt.day}`;
    const aktuelleUhrzeit = `${jetzt.hour}:${jetzt.minute}`;

    if (
      date < heute ||
      (date === heute && time <= aktuelleUhrzeit)
    ) {
      return json(
        {
          error:
            "Dieser Termin liegt in der Vergangenheit. Bitte wähle einen zukünftigen Termin."
        },
        400
      );
    }

    // Entscheidend ist das gewählte Termindatum.
    const businessHolidays = await readBusinessHolidays(env.DB);

    if (holidayForDate(businessHolidays, date)) {
      return json(
        {
          error:
            "Wir haben Betriebsurlaub. Bitte wähle einen anderen Tag."
        },
        409
      );
    }

    // Sonstige manuell geschlossene Tage.
    const closedDay = await env.DB
      .prepare(`
        SELECT date
        FROM closed_days
        WHERE date = ?
          AND COALESCE(reason, '') NOT IN ('Urlaub', 'Betriebsurlaub')
        LIMIT 1
      `)
      .bind(date)
      .first();

    if (closedDay) {
      return json(
        {
          error:
            "An diesem Tag sind keine Reservierungen möglich."
        },
        409
      );
    }

    let capacity =
      date >= "2027-02-01" ? 10 : DEFAULT_CAPACITY;

    let slotAllowed = false;

    const customDay = await env.DB
      .prepare(`
        SELECT COUNT(*) AS total
        FROM custom_slots
        WHERE date = ?
      `)
      .bind(date)
      .first();

    const hasCustomSlots = Number(customDay?.total || 0) > 0;
    const holiday = getRlpHoliday(date);

    if (holiday && !hasCustomSlots) {
      return json(
        {
          error:
            `Am Feiertag „${holiday.name}“ sind keine Reservierungen möglich.`,
          holiday: true,
          holidayName: holiday.name
        },
        409
      );
    }

    if (hasCustomSlots) {
      const customSlot = await env.DB
        .prepare(`
          SELECT time, capacity, is_closed
          FROM custom_slots
          WHERE date = ?
            AND time = ?
          LIMIT 1
        `)
        .bind(date, time)
        .first();

      if (
        customSlot &&
        Number(customSlot.is_closed || 0) === 0
      ) {
        slotAllowed = true;
        capacity = Number(
          customSlot.capacity || DEFAULT_CAPACITY
        );
      }
    } else {
      const weekday = new Date(
        `${date}T12:00:00`
      ).toLocaleDateString("de-DE", {
        weekday: "long",
        timeZone: "Europe/Berlin"
      });

      const standardTimes =
        date < "2027-02-01"
          ? NORMAL_TIMES[weekday] || []
          : weekday === "Freitag"
            ? ["13:00", "15:00", "17:00"]
            : [
                "Montag",
                "Dienstag",
                "Mittwoch",
                "Donnerstag"
              ].includes(weekday)
              ? ["15:00", "16:30", "18:00"]
              : NORMAL_TIMES[weekday] || [];

      const standardAllowed = standardTimes.includes(time);

      const legacySlot = await env.DB
        .prepare(`
          SELECT COUNT(*) AS total
          FROM blocked_slots
          WHERE date = ?
            AND time = ?
            AND reason != 'Admin – manuell gesperrt'
        `)
        .bind(date, time)
        .first();

      const legacyAllowed = Number(legacySlot?.total || 0) > 0;

      if (standardAllowed || legacyAllowed) {
        slotAllowed = true;
      }
    }

    const day = new Date(
      `${date}T12:00:00Z`
    ).getUTCDay();

    const outsideNewSchedule =
      date >= "2027-02-01" &&
      (
        (
          day >= 1 &&
          day <= 4 &&
          !["15:00", "16:30", "18:00"].includes(time)
        ) ||
        (
          day === 5 &&
          !["13:00", "15:00", "17:00"].includes(time)
        )
      );

    if (
      !slotAllowed ||
      (!hasCustomSlots && outsideNewSchedule)
    ) {
      return json(
        {
          error:
            "Diese Uhrzeit ist an diesem Tag nicht verfügbar."
        },
        409
      );
    }

    const blockedResult = await env.DB
      .prepare(`
        SELECT
          COALESCE(SUM(blocked_seats), 0) AS blocked
        FROM blocked_slots
        WHERE date = ?
          AND time = ?
      `)
      .bind(date, time)
      .first();

    const blocked = Number(blockedResult?.blocked || 0);

    const bookingResult = await env.DB
      .prepare(`
        SELECT
          COALESCE(SUM(persons), 0) AS booked
        FROM bookings
        WHERE date = ?
          AND time = ?
          AND status = 'Bestätigt'
      `)
      .bind(date, time)
      .first();

    const booked = Number(bookingResult?.booked || 0);
    const remaining = Math.max(
      0,
      capacity - blocked - booked
    );

    if (persons > remaining) {
      return json(
        {
          error:
            remaining > 0
              ? `Für diesen Termin sind nur noch ${remaining} Plätze frei.`
              : "Dieser Termin ist bereits ausgebucht."
        },
        409
      );
    }

    const id = crypto.randomUUID();

    const reviewConsent =
      body.reviewConsent === true
        ? "yes"
        : body.reviewConsent === false
          ? "no"
          : null;

    // Urlaub und Kapazität beim Speichern erneut prüfen.
    const inserted = await env.DB
      .prepare(`
        INSERT INTO bookings (
          id,
          name,
          email,
          phone,
          date,
          time,
          persons,
          note,
          cash_confirmed,
          phone_checked,
          safety_confirmed,
          review_consent,
          status
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Bestätigt'
        WHERE NOT EXISTS (
          SELECT 1
          FROM business_holiday_settings,
               json_each(periods_json) AS holiday
          WHERE json_extract(holiday.value, '$.start') <= ?
            AND json_extract(holiday.value, '$.end') >= ?
        )
        AND NOT EXISTS (
          SELECT 1
          FROM closed_days
          WHERE date = ?
            AND COALESCE(reason, '') NOT IN ('Urlaub', 'Betriebsurlaub')
        )
        AND ? <= COALESCE((
          SELECT capacity
          FROM custom_slots
          WHERE date = ?
            AND time = ?
            AND COALESCE(is_closed, 0) = 0
          LIMIT 1
        ), ?) - COALESCE((
          SELECT SUM(persons)
          FROM bookings
          WHERE date = ?
            AND time = ?
            AND status = 'Bestätigt'
        ), 0) - COALESCE((
          SELECT SUM(blocked_seats)
          FROM blocked_slots
          WHERE date = ?
            AND time = ?
        ), 0)
        AND (
          NOT EXISTS (
            SELECT 1
            FROM custom_slots
            WHERE date = ?
          )
          OR EXISTS (
            SELECT 1
            FROM custom_slots
            WHERE date = ?
              AND time = ?
              AND COALESCE(is_closed, 0) = 0
          )
        )
      `)
      .bind(
        id,
        name,
        email,
        phone,
        date,
        time,
        persons,
        note,
        cashConfirmed ? 1 : 0,
        phoneChecked ? 1 : 0,
        safetyConfirmed ? 1 : 0,
        reviewConsent,
        date,
        date,
        date,
        persons,
        date,
        time,
        date >= "2027-02-01" ? 10 : DEFAULT_CAPACITY,
        date,
        time,
        date,
        time,
        date,
        date,
        time
      )
      .run();

    if (!inserted.meta?.changes) {
      return json(
        {
          error:
            "Für diesen Termin sind keine ausreichenden Plätze mehr frei oder der Tag wurde inzwischen gesperrt."
        },
        409
      );
    }

    const reviewLabel =
      reviewConsent === "yes"
        ? "Ja"
        : reviewConsent === "no"
          ? "Nein"
          : "Nicht erfasst";

    await syncNubiCalendar(
      env,
      {
        id,
        name: `${name} [Bewertungslink: ${reviewLabel}]`,
        date,
        time,
        persons,
        note: [
          note,
          `Bewertungslink: ${reviewLabel}`
        ].filter(Boolean).join("\n")
      },
      "create"
    );

    const cancelUrl =
      `https://nubi-reservierung.pages.dev/api/cancel?id=${encodeURIComponent(id)}`;

    const customerTime =
      time === "18:30" ? "18:30–20:00" : time;

    const customerHtml = `
      <h2>Deine Reservierung bei Nubi Mainz 💕</h2>

      <p>Hallo ${name},</p>

      <p>
        deine Reservierung wurde erfolgreich bestätigt.
      </p>

      <p>
        <strong>Datum:</strong> ${date}<br>
        <strong>Uhrzeit:</strong> ${customerTime} Uhr<br>
        <strong>Personen:</strong> ${persons}
      </p>

      <p>
        Falls du deine Reservierung nicht wahrnehmen kannst,
        kannst du sie hier stornieren:
      </p>

      <p>
        <a href="${cancelUrl}">
          Reservierung stornieren
        </a>
      </p>

      ${
        reviewConsent === "yes"
          ? `
            <p>
              <a href="https://nubi-reservierung.pages.dev/api/review-consent?id=${encodeURIComponent(id)}">
                Bewertungslink abbestellen
              </a>
            </p>
          `
          : ""
      }

      <p>
        Wir freuen uns auf dich! 💕<br>
        Nubi Mainz
      </p>
    `;

        const ownerHtml = `
      <h2>Neue Nubi-Reservierung</h2>

      <p>
        <strong>Name:</strong> ${name}<br>
        <strong>E-Mail:</strong> ${email}<br>
        <strong>Telefon:</strong> ${phone || "-"}<br>
        <strong>Datum:</strong> ${date}<br>
        <strong>Uhrzeit:</strong> ${time} Uhr<br>
        <strong>Personen:</strong> ${persons}<br>
        <strong>Kapazität:</strong> ${capacity}<br>
        <strong>Notiz:</strong> ${note || "-"}<br>
        <strong>Buchungs-ID:</strong> ${id}
      </p>
    `;

    await Promise.all([
      sendEmail(
        env,
        email,
        "Deine Reservierung bei Nubi Mainz 💕",
        customerHtml,
        "confirmation-mail"
      ),
      sendEmail(
        env,
        OWNER_EMAIL,
        `Neue Reservierung – ${date} ${time} Uhr`,
        ownerHtml,
        "owner-mail"
      )
    ]);

    return json({
      success: true,
      id,
      capacity,
      remaining: remaining - persons
    });
  } catch (error) {
    console.error(error);

    return json(
      {
        error: "Reservierung konnte nicht gespeichert werden.",
        details: error?.message || String(error)
      },
      500
    );
  }
}
