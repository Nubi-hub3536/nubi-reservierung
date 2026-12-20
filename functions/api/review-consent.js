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
    return page("Ungültiger Link", "<p>Bitte verwende den Link aus deiner Buchungsbestätigung.</p>", 400);
  }
