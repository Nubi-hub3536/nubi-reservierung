function page(title, content, status = 200) {
  return new Response(`<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · Nubi Mainz</title>
</head>
<body>
  <main>
    <h1>${title}</h1>
    ${content}
  </main>
</body>
</html>`, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "same-origin"
    }
  });
}

function bookingId(request) {
  const id = new URL(request.url).searchParams.get("id") || "";
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
    ? id
    : null;
}

export async function onRequestGet({ request, env }) {
  const id = bookingId(request);

  if (!id) {
    return page(
      "Ungültiger Link",
      "<p>Bitte verwende den Link aus deiner Buchungsbestätigung.</p>",
      400
    );
  }

  const booking = await env.DB.prepare(
    "SELECT review_consent FROM bookings WHERE id = ?"
  ).bind(id).first();

  if (!booking) {
    return page(
      "Buchung nicht gefunden",
      "<p>Dieser Link ist nicht mehr verfügbar.</p>",
      404
    );
  }

  if (booking.review_consent !== "yes") {
    return page(
      "Kein Bewertungslink vorgesehen",
      "<p>Für diese Buchung ist keine Zustimmung zum Bewertungslink aktiv.</p>"
    );
  }

  return page("Bewertungslink abbestellen", `
    <p>Deine Reservierung bleibt bestehen.</p>
    <form method="post">
      <input type="hidden" name="id" value="${id}">
      <button type="submit">Zustimmung widerrufen</button>
    </form>
  `);
}

export async function onRequestPost({ request, env }) {
  const id = bookingId(request);
  const origin = new URL(request.url).origin;

  if (!id || request.headers.get("Origin") !== origin) {
    return page(
      "Ungültige Anfrage",
      "<p>Bitte öffne den Widerrufslink erneut.</p>",
      400
    );
  }

  const form = await request.formData();

  if (form.get("id") !== id) {
    return page(
      "Ungültige Anfrage",
      "<p>Bitte öffne den Widerrufslink erneut.</p>",
      400
    );
  }

  const booking = await env.DB.prepare(`
    UPDATE bookings
    SET review_consent = 'withdrawn'
    WHERE id = ? AND review_consent = 'yes'
    RETURNING id
  `).bind(id).first();

  if (!booking) {
    return page(
      "Keine aktive Zustimmung",
      "<p>Für diese Buchung ist kein Bewertungslink vorgesehen.</p>"
    );
  }

  return page(
    "Zustimmung widerrufen",
    "<p>Du erhältst keinen weiteren Bewertungslink für diese Buchung. Deine Reservierung bleibt bestehen.</p>"
  );
}
