// Generate a human-readable report entirely on the user's device.
// No network request, account credentials or authentication tokens are included.
export function formatProfileText(profile, teamName = id => id, now = new Date()) {
  const clean = value => String(value ?? '').replace(/\r\n?/g, '\n').trim();
  const line = (label, value) => clean(value) ? label + ': ' + clean(value) : '';
  const yesNo = value => value ? 'tak' : 'nie';
  const date = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium', timeStyle: 'short' }).format(now);
  const lines = ['MÓJ POMOCNIK — MOJE DANE', 'Wygenerowano: ' + date, line('Profil', profile.name), '',
    'NOTATKA', clean(profile.tomorrowNote) || 'Brak notatki.', '', 'LISTY ZADAŃ'];
  const lists = Array.isArray(profile.lists) ? profile.lists : [];
  if (!lists.length) lines.push('Brak list.');
  for (const list of lists) {
    lines.push('', clean(list.title) || 'Lista bez nazwy');
    const items = Array.isArray(list.items) ? list.items : [];
    if (!items.length) lines.push('Brak zadań.');
    for (const item of items) lines.push((item.done ? '[x] ' : '[ ] ') + clean(item.text));
    const reminder = list.reminder || {};
    if (reminder.title || reminder.due || reminder.target) {
      lines.push(...[line('Przypomnienie', reminder.title), line('Termin', reminder.due?.replace('T', ' ')), line('Lista w Przypomnieniach', reminder.target)].filter(Boolean));
    }
  }
  lines.push('', 'ULUBIONE DRUŻYNY');
  const favorites = Array.isArray(profile.favorites) ? profile.favorites : [];
  if (!favorites.length) lines.push('Brak ulubionych drużyn.');
  for (const id of favorites) lines.push('- ' + clean(teamName(id)));
  lines.push('', 'USTAWIENIA',
    line('Miasto prognozy', profile.weatherCity?.name ?? 'Lublin'),
    'Ukryj zdanie dnia: ' + yesNo(profile.hideQuotes),
    'Ukryj mały krok: ' + yesNo(profile.hideStep),
    ...(profile.shortcut ? [line('Nazwa skrótu', profile.shortcut)] : []));
  if (profile.quote?.current?.text) lines.push('', 'OSTATNIE ZDANIE DNIA', clean(profile.quote.current.text));
  return lines.join('\r\n') + '\r\n';
}
