const OWNER_EMAIL = "nubimainz@gmail.com";

const LABELS = {
  "calendar-sync":
    "Kalenderabgleich fehlgeschlagen",
  "confirmation-mail":
    "Bestätigungsmail konnte nicht verschickt werden",
  "owner-mail":
    "Buchungsbenachrichtigung konnte nicht verschickt werden",
  "cancellation-mail":
    "Stornierungsbenachrichtigung konnte nicht verschickt werden",
  "reminder-mail":
    "Terminerinnerung konnte nicht verschickt werden",
  "thanks-mail":
    "Dankesmail konnte nicht verschickt werden",
  "mail-job":
    "Automatischer Mail-Lauf fehlgeschlagen"
};

async function storage(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS nubi_operations_alerts (
      code TEXT PRIMARY KEY,
      occurrences INTEGER NOT NULL DEFAULT 1,
      version INTEGER NOT NULL DEFAULT 1,
      sent_version INTEGER NOT NULL DEFAULT 0,
      last_seen INTEGER NOT NULL,
      last_attempt_at INTEGER NOT NULL DEFAULT 0,
      last_sent_at INTEGER NOT NULL DEFAULT 0
    )
  `).run();
}

export async function flushOperationsAlerts(
  env,
  fetcher = fetch,
  now = Date.now()
) {
  const result = {
    sent: 0,
    failed: 0
  };

  try {
    if (!env.DB) {
      throw new Error("Datenbank fehlt.");
    }

    await storage(env.DB);

    const pending = await env.DB
      .prepare(`
        SELECT *
        FROM nubi_operations_alerts
        WHERE version > sent_version
          AND last_sent_at <= ?
          AND last_attempt_at <= ?
      `)
      .bind(
        now - 3600000,
        now - 300000
      )
      .all();

    if (!pending.results?.length) {
      return result;
    }

    if (!env.RESEND_API_KEY) {
      return {
        sent: 0,
        failed: 1
      };
    }

    for (const row of pending.results) {
      if (!LABELS[row.code]) continue;

      const claimed = await env.DB
        .prepare(`
          UPDATE nubi_operations_alerts
          SET last_attempt_at = ?
          WHERE code = ?
            AND version = ?
            AND last_sent_at <= ?
            AND last_attempt_at <= ?
          RETURNING code
        `)
        .bind(
          now,
          row.code,
          row.version,
          now - 3600000,
          now - 300000
        )
        .first();

      if (!claimed) continue;

      try {
        const lastSeen = new Intl.DateTimeFormat("de-DE", {
          timeZone: "Europe/Berlin",
          dateStyle: "short",
          timeStyle: "short"
        }).format(new Date(row.last_seen));

        const response = await fetcher(
          "https://api.resend.com/emails",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${env.RESEND_API_KEY}`,
              "Content-Type": "application/json",
              "Idempotency-Key":
                `nubi-operations/${row.code}/${row.version}`
            },
            body: JSON.stringify({
              from: "Nubi Mainz <reservierung@nubimainz.de>",
              to: [OWNER_EMAIL],
              subject:
                `NUBI · Technischer Hinweis: ${LABELS[row.code]}`,
              text:
                `${LABELS[row.code]}.\n\n` +
                `Neue Fehlermeldungen seit dem letzten Hinweis: ${
                  row.version - row.sent_version
                }.\n` +
                `Zuletzt festgestellt: ${lastSeen} (Mainzer Ortszeit).\n\n` +
                "Bitte prüfe die Reservierungsverwaltung und den letzten GitHub-Mail-Lauf:\n" +
                "https://nubi-reservierung.pages.dev/admin.html\n" +
                "https://github.com/Nubi-hub3536/nubi-reservierung/actions/workflows/send-review-emails.yml\n\n" +
                "Diese Meldung ändert keine Buchung. Eine gespeicherte Reservierung kann trotz fehlender Mail oder fehlendem Kalendereintrag bestehen. Bitte vor einer erneuten Buchung kontrollieren."
            }),
            signal: AbortSignal.timeout(10000)
          }
        );

        if (!response.ok) {
          throw new Error("Hinweis nicht angenommen.");
        }

        await env.DB
          .prepare(`
            UPDATE nubi_operations_alerts
            SET sent_version = ?,
                last_sent_at = ?
            WHERE code = ?
          `)
          .bind(
            row.version,
            now,
            row.code
          )
          .run();

        result.sent++;
      } catch {
        result.failed++;

        console.error(
          "NUBI: Technischer Hinweis konnte nicht zugestellt werden."
        );
      }
    }

    await env.DB
      .prepare(`
        DELETE FROM nubi_operations_alerts
        WHERE last_seen < ?
      `)
      .bind(now - 14 * 86400000)
      .run();
  } catch {
    result.failed++;

    console.error(
      "NUBI: Technische Fehler konnten nicht geprüft werden."
    );
  }

  return result;
}

export async function reportOperationFailure(
  env,
  code,
  fetcher = fetch,
  now = Date.now()
) {
  if (!LABELS[code]) {
    return {
      sent: 0,
      failed: 1
    };
  }

  try {
    if (!env.DB) {
      throw new Error("Datenbank fehlt.");
    }

    await storage(env.DB);

    await env.DB
      .prepare(`
        INSERT INTO nubi_operations_alerts (
          code,
          last_seen
        )
        VALUES (?, ?)
        ON CONFLICT(code) DO UPDATE SET
          occurrences = occurrences + 1,
          version = version + 1,
          last_seen = excluded.last_seen
      `)
      .bind(code, now)
      .run();
  } catch {
    console.error(
      "NUBI: Technischer Fehler konnte nicht vorgemerkt werden."
    );

    return {
      sent: 0,
      failed: 1
    };
  }

  return flushOperationsAlerts(env, fetcher, now);
}
