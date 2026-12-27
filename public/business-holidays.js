let businessHolidayRevision = null;

async function loadBusinessHolidays() {
  const message = document.getElementById('rangeMessage');

  try {
    const response = await fetch('/api/business-holidays', {
      cache: 'no-store'
    });

    if (!response.ok) {
      throw new Error('Betriebsurlaub konnte nicht geladen werden.');
    }

    const data = await response.json();
    businessHolidayRevision = data.revision;

    const list = document.getElementById('businessHolidayList');
    list.replaceChildren();

    const today = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Berlin'
    }).format(new Date());

    for (const period of data.periods.filter(
      period => period.end >= today
    )) {
      const item = document.createElement('p');

      item.textContent =
        period.start.split('-').reverse().join('.') +
        ' bis ' +
        period.end.split('-').reverse().join('.');

      list.append(item);
    }

    if (!list.children.length) {
      list.textContent = 'Kein anstehender Betriebsurlaub eingetragen.';
    }

    return true;
  } catch {
    businessHolidayRevision = null;
    message.textContent =
      'Betriebsurlaub konnte nicht geladen werden. Bitte die Seite neu laden.';
    return false;
  }
}

async function saveBusinessHoliday(action) {
  const message = document.getElementById('rangeMessage');
  const start = document.getElementById('rangeStart').value;
  const end = document.getElementById('rangeEnd').value;
  const pin = getPin();

  if (!pin || !start || !end || end < start) {
    message.textContent =
      'Bitte Admin-PIN sowie ersten und letzten Urlaubstag angeben.';
    return;
  }

  if (
    businessHolidayRevision === null &&
    !await loadBusinessHolidays()
  ) {
    return;
  }

  const confirmed = confirm(
    action === 'add'
      ? 'Betriebsurlaub für neue Reservierungen und Onlinebestellungen speichern? Bestehende Buchungen bleiben bestehen.'
      : 'Betriebsurlaub in diesem Zeitraum entfernen?'
  );

  if (!confirmed) return;

  try {
    const response = await fetch('/api/business-holidays', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        pin,
        action,
        start,
        end,
        revision: businessHolidayRevision
      })
    });

    const data = await response.json();

    if (!response.ok) {
      await loadBusinessHolidays();
      message.textContent =
        data.error || 'Betriebsurlaub konnte nicht gespeichert werden.';
      return;
    }

    await loadBusinessHolidays();

    message.textContent = action === 'add'
      ? 'Betriebsurlaub gespeichert.'
      : 'Betriebsurlaub entfernt.';

    if (getDate()) dateChanged();
  } catch {
    message.textContent =
      'Speicherstatus unklar. Bitte neu laden, bevor du erneut speicherst.';
    businessHolidayRevision = null;
  }
}

loadBusinessHolidays();
