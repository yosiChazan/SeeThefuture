// The team bot's fixed menus (decision 309), as pure functions: what to send, never a guess.
// WhatsApp's limits: up to 3 reply buttons (title ≤ 20 characters), a list of up to 10 rows
// (title ≤ 24, description ≤ 72), an interactive body ≤ 1024, a text ≤ 4096.

export type Button = { id: string; title: string };
export type Row = { id: string; title: string; description?: string };
export type Outgoing =
  | { kind: 'text'; text: string }
  | { kind: 'buttons'; text: string; buttons: Button[] }
  | { kind: 'list'; text: string; button: string; rows: Row[] }
  | { kind: 'link'; text: string; button: string; url: string }
  | { kind: 'template'; name: string; lang: string; params: string[]; text: string }
  | { kind: 'media'; media: 'image' | 'video' | 'audio' | 'document'; url: string; caption: string }
  | { kind: 'reaction'; message_id: string; emoji: string }
  | { kind: 'flow'; text: string; button: string; flow_id: string; token: string; mode: 'draft' | 'published'; data: Record<string, string> };

export type Apartment = { property_id: string; short_code: string | null; label: string; city: string; party_id: string | null; party_name: string | null; country_code: string };
export type Client = { party_id: string; name: string; apartments: number };
export type LogLine = { created_at: string; author_name: string; body: string | null; media_kind: string | null; property_id: string | null; short_code?: string | null; label?: string | null; media_no?: number };

const cut = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1) + '…');

// "ד 48 the boiler broke" → { code: '48', rest: 'the boiler broke' } (decision 330): ד, then the
// apartment's code, its number with a letter when the number repeats ("ד 48A"), or the old form
// ("ד B17"). Without the ד a message that starts with a number is just a message.
export function splitCode(text: string): { code: string; rest: string } | null {
  const m = /^\s*ד\s*([0-9]{1,4}[A-Za-z]?|[A-Za-z]{1,3}[0-9]{1,4})(?=$|[\s,.:;\-–])[\s,.:;\-–]*([\s\S]*)$/.exec(text ?? '');
  return m ? { code: m[1].toUpperCase(), rest: m[2].trim() } : null;
}
export const codeName = (code: string) => `ד ${code}`;

export const isHistory = (text: string) => /^\s*(היסטוריה|history)\s*[?.!]*\s*$/i.test(text ?? '');
export const isCancel = (text: string) => /^\s*(ביטול|cancel)\s*$/i.test(text ?? '');

// The pinned menu (decision 329): one message that each member pins in the chat. Two buttons send
// at once ("המשך שיחה", "שיחות אחרונות"); search and a private line are links that only leave a draft
// in the typing box ("חיפוש ", "פרטי יוסי "), since a WhatsApp button always sends.
export const isMenu = (text: string) => /^\s*(תפריט|menu)\s*$/i.test(text ?? '');
// Short words for the menu (decision 329): "חיפוש נימני" or "ח נימני" → 'נימני'; the word alone → '';
// anything else → null. Likewise "המשך …" or "ה …" (the rest goes on the last conversation), and
// "אחרונות" or "א" alone.
const lead = (words: string) => new RegExp(`^\\s*(?:${words})(?:$|[\\s:,]+([\\s\\S]*))$`);
export function searchOf(text: string): string | null {
  const m = lead('חיפוש|ח').exec(text ?? '');
  return m ? (m[1] ?? '').trim() : null;
}
export function continueOf(text: string): string | null {
  const m = lead('המשך|ה').exec(text ?? '');
  return m ? (m[1] ?? '').trim() : null;
}
export const isRecent = (text: string) => /^\s*(אחרונות|א)\s*$/.test(text ?? '');
// "פרטי יוסי מה שלומך" or "פ יוסי …" → to the member named יוסי (the longest matching name wins).
// With one name only, the name can be left out: "פ מה שלומך".
export function privateOf(text: string, names: string[]): { to: string; rest: string } | null {
  const m = lead('פרטי|פ').exec(text ?? '');
  if (!m) return null;
  const after = (m[1] ?? '').trim();
  const to = [...names].sort((a, b) => b.length - a.length).find((n) => n && (after === n || after.startsWith(n + ' ') || after.startsWith(n + '\n') || after.startsWith(n + ',') || after.startsWith(n + ':')));
  if (to) return { to, rest: after.slice(to.length).replace(/^[\s,:]+/, '').trim() };
  return names.length === 1 ? { to: names[0], rest: after } : null;
}
const draft = (number: string, text: string) => `https://wa.me/${number.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
export function pinMenu(number: string, privateTo: string[]): Outgoing {
  const lines = [
    '📌 *תפריט* (כדאי להצמיד: לחיצה ארוכה על ההודעה ← הצמדה)',
    '',
    `🔍 *חיפוש* – משאיר "חיפוש" בתיבה, מוסיפים שם ושולחים:\n${draft(number, 'חיפוש ')}`,
    ...privateTo.map((n) => `🔒 *פרטי ל${n}* – רק אליו, לא על לקוח:\n${draft(number, `פרטי ${n} `)}`),
    '',
    '*המשך שיחה* – מה שתכתוב נשמר על השיחה האחרונה.',
    '*שיחות אחרונות* – 10 השיחות האחרונות, לבחירה.',
    '',
    'קיצורים בהקלדה: *ח* נימני (חיפוש) · *ה* והטקסט (המשך) · *א* (אחרונות) · *פ* והטקסט (פרטי) · *ד* 48 והטקסט (דירה לפי הקוד)',
  ];
  return { kind: 'buttons', text: cut(lines.join('\n'), 1024), buttons: [{ id: 'pin:cont', title: 'המשך שיחה' }, { id: 'pin:recent', title: 'שיחות אחרונות' }] };
}
export type Recent = { party_id: string; property_id: string | null; client: string; place: string; at: string };
export function recentList(items: Recent[]): Outgoing {
  if (!items.length) return { kind: 'text', text: 'אין עדיין שיחות. אפשר לחפש לקוח בקישור "חיפוש" שבתפריט.' };
  return { kind: 'list', text: 'השיחות האחרונות, החדשה למעלה:', button: 'בחירת שיחה',
    rows: items.slice(0, 10).map((r) => ({ id: `r:${r.party_id}:${r.property_id ?? 'g'}`, title: cut(r.client, 24), description: cut(`${r.place} · ${when(r.at)}`, 72) })) };
}
// Hebrew and an address in Latin letters on one line come out jumbled in WhatsApp, so each part
// gets its own line, and a Hebrew line starts with a right-to-left mark.
const RLM = '\u200f';
export function inConversation(client: string, place: string, saved = 0): Outgoing {
  const lines = [
    ...(saved ? [`${RLM}✅ נשמר${saved > 1 ? ` (${saved} הודעות)` : ''}`] : []),
    `${RLM}עכשיו בשיחה: *${client}*`,
    ...place.split(' · ').map((x) => `${/^[\u0590-\u05FF]/.test(x) ? RLM : ''}📍 ${x}`),
    '',
    `${RLM}מה שתכתוב מעכשיו נשמר כאן, עד "ביטול" או בחירת שיחה אחרת.`,
  ];
  return { kind: 'text', text: lines.join('\n') };
}
// Entering a conversation comes with the client's history a tap away.
export function withHistory(o: Outgoing): Outgoing {
  const text = o.kind === 'text' ? o.text : '';
  return { kind: 'buttons', text: cut(`${text}\n\n${RLM}היסטוריה של הלקוח:`, 1024), buttons: [{ id: 'h:1', title: 'יום אחרון' }, { id: 'h:7', title: 'שבוע אחרון' }, { id: 'h:30', title: 'חודש אחרון' }] };
}
// A private line (decision 329), and how its author is read back from it for a swipe-reply.
export const PRIVATE_MARK = '🔒 ';
export function privateNotice(author: string, body: string): string {
  return cut(`${PRIVATE_MARK}*${author}* (פרטי):\n${body}`, 4096);
}
export function privateAuthor(sent: string | null): string | null {
  const m = new RegExp(`^${PRIVATE_MARK}\\*([^*]+)\\* \\(פרטי\\)`).exec(sent ?? '');
  return m ? m[1] : null;
}

export function apartmentTitle(a: Apartment): string {
  return a.short_code ? `${codeName(a.short_code)} · ${a.label}` : a.label;
}

// The search window (decision 312): a button that opens the page, first of all.
export function pickLink(url: string): Outgoing {
  return { kind: 'link', text: 'על איזו דירה לשמור? לחץ על "חיפוש לקוח", הקלד שם ובחר דירה.\n\nבלי לחכות בכלל: ד, קוד הדירה והטקסט, למשל ד 48 נשבר הדוד', button: 'חיפוש לקוח', url };
}

// The first question, a ready list: the apartments this person wrote about lately (one tap and
// it is saved), then by city, the manager's apartments, a typed search, cancel.
export function firstMenu(recent: Apartment[], isManager: boolean): Outgoing {
  const fixed: Row[] = [
    { id: 'city', title: 'לפי עיר', description: 'עיר, לקוח, דירה, בלחיצות' },
    ...(isManager ? [{ id: 'mine', title: 'הדירות שלי', description: 'הדירות שאתה מנהל' }] : []),
    { id: 'search', title: 'חיפוש בהקלדה כאן', description: 'הקלדת חלק משם הלקוח בצ\'אט' },
    { id: 'cancel', title: 'ביטול' },
  ];
  const rows: Row[] = recent.slice(0, 10 - fixed.length).map((a) => ({ id: `p:${a.property_id}`, title: cut(a.short_code ? `${codeName(a.short_code)} · ${a.party_name ?? ''}` : (a.party_name ?? a.label), 24), description: cut(a.label, 72) }));
  const text = rows.length ? 'או מהרשימה: הדירות שכתבת עליהן לאחרונה, לפי עיר, או ביטול.' : 'או: לפי עיר, או ביטול.';
  return { kind: 'list', text: cut(text, 1024), button: 'בחירת דירה', rows: [...rows, ...fixed] };
}

const clientsOf = (list: Apartment[]) => [...new Map(list.filter((a) => a.party_id).map((a) => [a.party_id!, a.party_name ?? ''])).entries()]
  .sort((a, b) => a[1].localeCompare(b[1], 'he'));

export function chooseCity(all: Apartment[]): Outgoing {
  const cities = [...new Set(all.map((a) => a.city))].sort((a, b) => a.localeCompare(b, 'he'));
  const rows: Row[] = cities.slice(0, cities.length > 10 ? 9 : 10).map((c) => ({ id: `city:${c}`, title: cut(c, 24), description: `${clientsOf(all.filter((a) => a.city === c)).length} לקוחות` }));
  if (cities.length > 10) rows.push({ id: 'search', title: 'חיפוש לקוח', description: 'עוד ערים: לפי שם הלקוח' });
  return { kind: 'list', text: 'באיזו עיר?', button: 'בחירת עיר', rows };
}

// The clients of a city: one list when 10 or fewer, else groups by name ("אהרון – כהן").
export function chooseCityClient(city: string, all: Apartment[], group?: number): Outgoing {
  const clients = clientsOf(all.filter((a) => a.city === city));
  const asRows = (cs: [string, string][]) => cs.map(([id, name]) => ({ id: `c:${id}`, title: cut(name, 24), description: `${all.filter((a) => a.city === city && a.party_id === id).length} דירות ב${city}` }));
  if (clients.length <= 10) return { kind: 'list', text: `לקוחות ב${city}:`, button: 'בחירת לקוח', rows: asRows(clients) };
  const size = Math.ceil(clients.length / Math.min(10, Math.ceil(clients.length / 10)));
  const groups: [string, string][][] = [];
  for (let i = 0; i < clients.length; i += size) groups.push(clients.slice(i, i + size));
  if (group !== undefined && groups[group]) {
    const g = groups[group];
    if (g.length <= 10) return { kind: 'list', text: `לקוחות ב${city}:`, button: 'בחירת לקוח', rows: asRows(g) };
  }
  return {
    kind: 'list', text: `ב${city} יש ${clients.length} לקוחות. לפי שם:`, button: 'בחירה לפי שם',
    rows: groups.slice(0, 10).map((g, i) => ({ id: `cg:${i}:${city}`, title: cut(`${g[0][1]} – ${g[g.length - 1][1]}`, 24), description: `${g.length} לקוחות` })),
  };
}

// Apartments to choose from: a list of up to 10 rows. More than 10: the cities first, or (inside
// one city) the first 9 and a search. withGeneral adds "general, for the client".
export function chooseApartment(list: Apartment[], heading: string, general?: { party_id: string }): Outgoing {
  const extra = general ? 1 : 0;
  if (list.length + extra <= 10) {
    const rows: Row[] = list.map((a) => ({ id: `p:${a.property_id}`, title: cut(a.short_code ? `${codeName(a.short_code)} · ${a.label}` : a.label, 24), description: cut(`${a.label}${a.party_name ? ' · ' + a.party_name : ''}`, 72) }));
    if (general) rows.push({ id: `g:${general.party_id}`, title: 'כללי ללקוח', description: 'נוגע ללקוח ולא לדירה אחת' });
    return { kind: 'list', text: cut(heading, 1024), button: 'בחירת דירה', rows };
  }
  const cities = [...new Set(list.map((a) => a.city))];
  if (cities.length > 1 && cities.length <= 10) {
    return { kind: 'list', text: cut(`${heading}\nבאיזו עיר?`, 1024), button: 'בחירת עיר', rows: cities.map((c) => ({ id: `city:${c}`, title: cut(c, 24), description: `${list.filter((a) => a.city === c).length} דירות` })) };
  }
  const rows: Row[] = list.slice(0, 9 - extra).map((a) => ({ id: `p:${a.property_id}`, title: cut(a.short_code ? `${codeName(a.short_code)} · ${a.label}` : a.label, 24), description: cut(`${a.label}${a.party_name ? ' · ' + a.party_name : ''}`, 72) }));
  if (general) rows.push({ id: `g:${general.party_id}`, title: 'כללי ללקוח', description: 'נוגע ללקוח ולא לדירה אחת' });
  rows.push({ id: 'search', title: 'חיפוש לקוח', description: `יש ${list.length} דירות; חיפוש לפי שם הלקוח` });
  return { kind: 'list', text: cut(heading, 1024), button: 'בחירת דירה', rows };
}

// Search words (decision 334): a country, a city or a project, in Hebrew or in English, finds
// all its apartments. Each group lists names that mean the same place.
const PLACES: string[][] = [
  ['אוקראינה', 'ukraine'], ['רומניה', 'romania'], ['גאורגיה', 'גרוזיה', 'georgia'], ['יוון', 'greece'],
  ['קייב', 'קיוב', 'kyiv', 'kiev'], ['אודסה', 'odessa', 'odesa'], ['בטומי', 'batumi'], ['טביליסי', 'tbilisi'],
  ['בוקרשט', 'bucharest'], ['אתונה', 'athens'],
  ['לייק סיטי', 'lake city'], ['אליאנס', 'alliance'], ['מריוט', 'marriott'], ['קורטיארד', 'courtyard'], ['ארקדיה', 'arcadia'],
  ['פנורמה', 'panorama'], ['מרינה', 'marina'], ['מטרופוליס', 'metropolis'], ['הולידיי אין', 'holiday inn'],
  ['טובול', 'tobol'], ['לאקי לנד', 'lucky land'], ['אקדימוס', 'akadimos'], ['בודה', 'boda'],
];
const COUNTRY_NAMES: Record<string, string> = { UA: 'אוקראינה ukraine', RO: 'רומניה romania', GE: 'גאורגיה georgia', GR: 'יוון greece' };
// Typing mistakes are forgiven (decision 337): final letters, ו and י (רמניה = רומניה) are
// ignored, and one wrong, missing or extra letter (two in a long word) still matches.
const FINALS: Record<string, string> = { 'ם': 'מ', 'ן': 'נ', 'ץ': 'צ', 'ף': 'פ', 'ך': 'כ' };
export const normWord = (w: string) => w.toLowerCase().replace(/[םןץףך]/g, (c) => FINALS[c]).replace(/[וי]/g, '');
function lev(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur.push(Math.min(prev.at(j)! + 1, cur.at(j - 1)! + 1, prev.at(j - 1)! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = cur;
  }
  return prev.at(b.length)!;
}
// Close = the same once final letters, ו and י are ignored, or one letter apart as typed (two in a
// word of 7 letters or more). Not "after ignoring ו/י, one apart": that made קליימן = זלמן.
export function close(a: string, b: string): boolean {
  const x = normWord(a), y = normWord(b);
  if (x === y) return x.length > 1;
  const p = a.toLowerCase(), q = b.toLowerCase();
  const n = Math.min(p.length, q.length);
  if (n < 4) return false;
  const d = lev(p, q);
  return d <= 1 || (n >= 7 && d <= 2);
}
const words = (s: string) => s.toLowerCase().replace(/[,.:;!?"׳״'()\-–·]/g, ' ').split(/\s+/).filter(Boolean);
// A query word (or two words, for "לייק סיטי") against a name of one or two words.
const nameIn = (n: string, ws: string[]) => {
  const parts = n.split(' ');
  for (let i = 0; i + parts.length <= ws.length; i++) if (parts.every((p, k) => close(ws.at(i + k)!, p))) return i;
  return -1;
};
// The apartments that match every word of the query (a place name counts as one word); if none
// matches all, those that match the most words.
export function matchApartments(list: Apartment[], q: string, extra: (a: Apartment) => string = () => ''): Apartment[] {
  let rest = words(q);
  const groups: string[][] = [];
  for (const names of PLACES) {
    for (const n of names) {
      const i = nameIn(n, rest);
      if (i >= 0) { groups.push(names); rest = [...rest.slice(0, i), ...rest.slice(i + n.split(' ').length)]; break; }
    }
  }
  for (const w of rest.filter((x) => x.length >= 2)) groups.push([w]);
  if (!groups.length) return [];
  const textOf = (a: Apartment) => {
    const city = PLACES.find((g) => g.includes(a.city.toLowerCase()));
    const t = `${a.label} ${a.city} ${city?.join(' ') ?? ''} ${COUNTRY_NAMES[a.country_code] ?? ''} ${a.party_name ?? ''} ${a.short_code ?? ''} ${extra(a)}`.toLowerCase();
    return { t, ws: words(t) };
  };
  // An exact hit counts before a near one: with "קליינמן" typed, no apartment of a near name shows.
  const hit = (x: { t: string; ws: string[] }, g: string[]) => (g.some((n) => x.t.includes(n)) ? 2 : g.some((n) => nameIn(n, x.ws) >= 0) ? 1 : 0);
  const scored = list.map((a) => { const x = textOf(a); const h = groups.map((g) => hit(x, g)); return { a, n: h.filter(Boolean).length, e: h.filter((v) => v === 2).length }; });
  const best = Math.max(0, ...scored.map((x) => x.n));
  if (!best) return [];
  const top = scored.filter((x) => x.n === best);
  const exact = Math.max(...top.map((x) => x.e));
  return top.filter((x) => x.e === exact).map((x) => x.a);
}

// Found apartments (decision 337): a page of 9 in a list with "more", and every one of them in one
// text message, each with its code, so a long result is read at a glance.
export function foundPage(list: Apartment[], heading: string, from = 0): Outgoing {
  const all = list.length <= 10 ? list : list.slice(from, from + 9);
  const rows: Row[] = all.map((a) => ({ id: `p:${a.property_id}`, title: cut(a.short_code ? `${codeName(a.short_code)} · ${a.label}` : a.label, 24), description: cut(`${a.label}${a.party_name ? ' · ' + a.party_name : ''}`, 72) }));
  if (list.length > 10 && from + 9 < list.length) rows.push({ id: `more:${from + 9}`, title: 'עוד תוצאות', description: `${from + 10}–${Math.min(from + 18, list.length)} מתוך ${list.length}` });
  const text = list.length > 10 ? `${heading}\n${from + 1}–${Math.min(from + 9, list.length)} מתוך ${list.length}` : heading;
  return { kind: 'list', text: cut(text, 1024), button: 'בחירת דירה', rows };
}
export function foundText(list: Apartment[]): string {
  const lines = list.map((a) => `${a.short_code ? `*${codeName(a.short_code)}* · ` : ''}${a.label.split(' · ')[0]}${a.party_name ? ` · ${a.party_name}` : ''}`);
  let out = `נמצאו ${list.length} דירות. לבחירה: הקוד ("ד 48") או מהרשימה.\n`;
  for (const [i, l] of lines.entries()) {
    if (out.length + l.length > 3900) { out += `\n… ועוד ${lines.length - i}. כדאי להוסיף מילה לחיפוש.`; break; }
    out += `\n${l}`;
  }
  return out;
}

export function chooseClient(found: Client[], q: string): Outgoing {
  if (!found.length) return { kind: 'text', text: `לא נמצא לקוח עם "${cut(q, 40)}". אפשר להקליד שוב חלק מהשם, או "ביטול".` };
  if (found.length > 10) return { kind: 'text', text: `יש יותר מ-10 לקוחות עם "${cut(q, 40)}". כדאי להקליד עוד אותיות.` };
  return {
    kind: 'list', text: found.length === 1 ? 'נמצא לקוח אחד:' : `נמצאו ${found.length} לקוחות:`, button: 'בחירת לקוח',
    rows: found.map((c) => ({ id: `c:${c.party_id}`, title: cut(c.name, 24), description: c.apartments === 1 ? 'דירה אחת' : `${c.apartments} דירות` })),
  };
}

export function askPeriod(clientName: string): Outgoing {
  return { kind: 'buttons', text: `על איזו תקופה? (הלקוח: ${cut(clientName, 60)})`, buttons: [
    { id: 'h:7', title: 'שבוע אחרון' }, { id: 'h:30', title: 'חודש אחרון' }, { id: 'hc', title: 'לקוח אחר' },
  ] };
}

export function saved(clientName: string, where: string, count: number): Outgoing {
  return { kind: 'text', text: `נשמר על ${clientName}, ${where}${count > 1 ? ` (${count} הודעות)` : ''}.` };
}

function when(iso: string) {
  const p = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso));
  const v = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${v('day')}.${v('month')} ${v('hour')}:${v('minute')}`;
}
const MEDIA_HE: Record<string, string> = { image: 'תמונה', video: 'סרטון', audio: 'הקלטה', document: 'קובץ', sticker: 'מדבקה' };
export const mediaName = (kind: string | null) => MEDIA_HE[kind ?? ''] ?? 'קובץ';
export const placeOf = (l: LogLine) => (l.property_id ? (l.short_code ? codeName(l.short_code) : (l.label ?? 'דירה')) : 'כללי');

// The lines themselves, in the order they were written (decision 316), one WhatsApp message each;
// never a summary. A heading first; then each line: date and time, who wrote, where (apartment code
// or "כללי"), and the words. A picture or file goes as itself, with that heading as its caption.
// At most HISTORY_MAX lines, the latest; the rest are in the system.
export const HISTORY_MAX = 30;
export type HistoryLine = LogLine & { media_url?: string | null };
export function history(clientName: string, days: number, lines: HistoryLine[], link: string | null): Outgoing[] {
  const sorted = [...lines].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const shown = sorted.slice(-HISTORY_MAX);
  const count = lines.length === 1 ? 'הודעה אחת' : `${lines.length} הודעות`;
  const head = `${clientName} · ${days === 1 ? 'יום אחרון' : days === 7 ? 'שבוע אחרון' : 'חודש אחרון'} · ${count}`;
  if (!lines.length) return [{ kind: 'text', text: `${head}\nלא נכתב כלום בתקופה הזו.` }];
  const more = shown.length < lines.length ? `\n${HISTORY_MAX} האחרונות למטה. הקודמות במערכת${link ? `: ${link}` : '.'}` : '';
  const out: Outgoing[] = [{ kind: 'text', text: head + more }];
  for (const l of shown) {
    const top = `${when(l.created_at)} · ${l.author_name} · ${placeOf(l)}`;
    const words = l.body ? l.body.trim() : '';
    if (l.media_kind && l.media_url) {
      const media = (['image', 'video', 'audio'].includes(l.media_kind) ? l.media_kind : 'document') as 'image' | 'video' | 'audio' | 'document';
      out.push({ kind: 'media', media, url: l.media_url, caption: cut(words ? `${top}\n${words}` : top, 1024) });
      if (media === 'audio') out.push({ kind: 'text', text: top });   // a recording has no caption
    } else {
      const mark = l.media_kind ? ` [${mediaName(l.media_kind)}, במערכת]` : '';
      out.push({ kind: 'text', text: cut(`${top}\n${words}${mark}`.trim(), 4096) });
    }
  }
  return out;
}

// A line, to everyone else who may see the client (decision 319): who wrote, on whom, where, and
// the words. A picture or file goes as itself, with this as its caption. Outside WhatsApp's 24 hours
// only an approved template may go: its three values hold the same, on one line each.
export function notice(author: string, client: string, place: string, body: string | null, mediaKind: string | null, mediaUrl: string | null): Outgoing {
  const top = `*${author}* על *${client}* · ${place}`;
  const words = (body ?? '').trim();
  if (mediaKind && mediaUrl) {
    const media = (['image', 'video', 'audio'].includes(mediaKind) ? mediaKind : 'document') as 'image' | 'video' | 'audio' | 'document';
    return { kind: 'media', media, url: mediaUrl, caption: cut(words ? `${top}\n${words}` : top, 1024) };
  }
  const mark = mediaKind ? ` [${mediaName(mediaKind)}, במערכת]` : '';
  return { kind: 'text', text: cut(`${top}\n${words}${mark}`, 4096) };
}
const flat = (s: string, n: number) => cut(s.replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim() || '-', n);
export function noticeTemplate(name: string, lang: string, author: string, client: string, place: string, body: string | null, mediaKind: string | null): Outgoing {
  const words = (body ?? '').trim() || (mediaKind ? `[${mediaName(mediaKind)}]` : '');
  return { kind: 'template', name, lang, params: [flat(author, 60), flat(`${client} · ${place}`, 120), flat(words, 900)], text: `${author} על ${client} · ${place}\n${words}` };
}

// The WhatsApp API body of a message.
export function payload(to: string, o: Outgoing): Record<string, unknown> {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };
  if (o.kind === 'text') return { ...base, type: 'text', text: { body: o.text, preview_url: false } };
  if (o.kind === 'reaction') return { ...base, type: 'reaction', reaction: { message_id: o.message_id, emoji: o.emoji } };
  if (o.kind === 'template') return { ...base, type: 'template', template: { name: o.name, language: { code: o.lang }, components: [{ type: 'body', parameters: o.params.map((t) => ({ type: 'text', text: t })) }] } };
  if (o.kind === 'media') return { ...base, type: o.media, [o.media]: o.media === 'audio' ? { link: o.url } : { link: o.url, caption: o.caption } };
  if (o.kind === 'flow') return { ...base, type: 'interactive', interactive: { type: 'flow', body: { text: o.text }, action: { name: 'flow', parameters: {
    flow_message_version: '3', flow_token: o.token, flow_id: o.flow_id, flow_cta: cut(o.button, 30), flow_action: 'navigate', mode: o.mode,
    flow_action_payload: { screen: 'SEARCH', data: o.data },
  } } } };
  if (o.kind === 'link') return { ...base, type: 'interactive', interactive: { type: 'cta_url', body: { text: o.text }, action: { name: 'cta_url', parameters: { display_text: cut(o.button, 20), url: o.url } } } };
  if (o.kind === 'buttons') return { ...base, type: 'interactive', interactive: { type: 'button', body: { text: o.text }, action: { buttons: o.buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: cut(b.title, 20) } })) } } };
  return { ...base, type: 'interactive', interactive: { type: 'list', body: { text: o.text }, action: { button: cut(o.button, 20), sections: [{ title: 'בחירה', rows: o.rows.map((r) => ({ id: r.id.slice(0, 200), title: cut(r.title, 24), ...(r.description ? { description: cut(r.description, 72) } : {}) })) }] } } };
}

// How the bot's message reads in the inbox.
export function asText(o: Outgoing): string {
  if (o.kind === 'text') return o.text;
  if (o.kind === 'link') return `${o.text}\n🔗 ${o.button}`;
  if (o.kind === 'flow') return `${o.text}\n📋 ${o.button}`;
  if (o.kind === 'media') return `[${mediaName(o.media)}] ${o.caption}`;
  if (o.kind === 'template') return o.text;
  if (o.kind === 'reaction') return o.emoji;
  const opts = o.kind === 'buttons' ? o.buttons.map((b) => b.title) : o.rows.map((r) => r.title);
  return `${o.text}\n${opts.map((t) => `▫️ ${t}`).join('\n')}`;
}

// The ids a menu offers: only those are taken back.
export function idsOf(o: Outgoing): string[] {
  return o.kind === 'buttons' ? o.buttons.map((b) => b.id) : o.kind === 'list' ? o.rows.map((r) => r.id) : [];
}
