import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askPeriod, chooseApartment, chooseCity, chooseCityClient, firstMenu, chooseClient, history, idsOf, inConversation, matchApartments, close, foundPage, foundText, continueOf, withHistory, isHistory, isMenu, isRecent, payload, pinMenu, privateAuthor, privateNotice, privateOf, recentList, searchOf, splitCode, type Apartment } from './bot-logic.ts';

const apt = (i: number, city = 'בוקרשט', code: string | null = null): Apartment => ({
  property_id: `p${i}`, short_code: code, label: `Calea Victoriei ${i}, דירה ${i} · ${city}`, city, party_id: 'c1', party_name: 'אהרון לוי', country_code: 'RO',
});

test('an apartment code is the first word: letters, then digits', () => {
  assert.deepEqual(splitCode('ד 48 נשבר הדוד'), { code: '48', rest: 'נשבר הדוד' });
  assert.deepEqual(splitCode('ד48a: נשבר'), { code: '48A', rest: 'נשבר' });
  assert.deepEqual(splitCode('ד B17'), { code: 'B17', rest: '' });
  assert.equal(splitCode('48 נשבר'), null);
  assert.equal(splitCode('B17 נשבר'), null);
  assert.equal(splitCode('דירה 48 נשבר'), null);
  assert.equal(splitCode('ד 48AB נשבר'), null);
  assert.equal(splitCode('2024 היה טוב'), null);
});

test('history is asked by the word alone', () => {
  assert.ok(isHistory('היסטוריה'));
  assert.ok(isHistory(' היסטוריה? '));
  assert.ok(!isHistory('היסטוריה של לוי'));
});

test('the first question is a ready list: recent apartments first, then by city, mine (a manager), search, cancel', () => {
  assert.deepEqual(idsOf(firstMenu([], false)), ['city', 'search', 'cancel']);
  assert.deepEqual(idsOf(firstMenu([apt(1), apt(2)], true)), ['p:p1', 'p:p2', 'city', 'mine', 'search', 'cancel']);
  assert.equal(idsOf(firstMenu([...Array(12)].map((_, i) => apt(i)), true)).length, 10);
});

const owned = (i: number, city: string, name: string): Apartment => ({ ...apt(i, city), party_id: `c-${name}`, party_name: name });

test('by city: the cities, then the clients of one, in groups by name when more than 10', () => {
  const all = [owned(1, 'בוקרשט', 'לוי'), owned(2, 'בוקרשט', 'כהן'), owned(3, 'קייב', 'לוי')];
  assert.deepEqual(idsOf(chooseCity(all)), ['city:בוקרשט', 'city:קייב']);
  assert.deepEqual(idsOf(chooseCityClient('בוקרשט', all)), ['c:c-כהן', 'c:c-לוי']);
  const many = [...Array(35)].map((_, i) => owned(i, 'אודסה', `לקוח ${String(i).padStart(2, '0')}`));
  const groups = idsOf(chooseCityClient('אודסה', many));
  assert.deepEqual(groups, ['cg:0:אודסה', 'cg:1:אודסה', 'cg:2:אודסה', 'cg:3:אודסה']);
  const g1 = idsOf(chooseCityClient('אודסה', many, 1));
  assert.ok(g1.length <= 10 && g1.every((id) => id.startsWith('c:')));
  const seen = new Set([0, 1, 2, 3].flatMap((g) => idsOf(chooseCityClient('אודסה', many, g))));
  assert.equal(seen.size, 35);
});

test('up to 10 apartments are one list; more go by city first; one city: 9 and a search', () => {
  const few = chooseApartment([apt(1), apt(2)], 'x', { party_id: 'c1' });
  assert.deepEqual(idsOf(few), ['p:p1', 'p:p2', 'g:c1']);
  const many = [...Array(8)].map((_, i) => apt(i, 'בוקרשט')).concat([...Array(5)].map((_, i) => apt(20 + i, 'קונסטנצה')));
  assert.deepEqual(idsOf(chooseApartment(many, 'x')), ['city:בוקרשט', 'city:קונסטנצה']);
  const oneCity = [...Array(15)].map((_, i) => apt(i));
  const ids = idsOf(chooseApartment(oneCity, 'x', { party_id: 'c1' }));
  assert.equal(ids.length, 10);
  assert.deepEqual(ids.slice(-2), ['g:c1', 'search']);
});

test('clients: none, too many, or a list', () => {
  assert.equal(chooseClient([], 'לוי').kind, 'text');
  assert.equal(chooseClient([...Array(11)].map((_, i) => ({ party_id: `c${i}`, name: 'לוי', apartments: 1 })), 'לוי').kind, 'text');
  assert.deepEqual(idsOf(chooseClient([{ party_id: 'c1', name: 'אהרון לוי', apartments: 2 }], 'לוי')), ['c:c1']);
});

test('WhatsApp limits: titles are cut to 20 and 24 characters', () => {
  const long = { ...apt(1), short_code: null, label: 'שם ארוך מאוד של בניין שלא נגמר לעולם, דירה 1 · בוקרשט' };
  const p = payload('972500000001', chooseApartment([long], 'x')) as any;
  assert.ok(p.interactive.action.sections[0].rows[0].title.length <= 24);
  const b = payload('972500000001', askPeriod('אהרון לוי')) as any;
  assert.ok(b.interactive.action.buttons.every((x: any) => x.reply.title.length <= 20));
  const f = payload('972500000001', firstMenu([long], true)) as any;
  assert.ok(f.interactive.action.sections[0].rows.every((x: any) => x.title.length <= 24));
});

test('history sends each line as its own message, in the order written, with time, writer and place', () => {
  const out = history('אהרון לוי', 30, [
    { created_at: '2026-12-27T07:12:00Z', author_name: 'מיכאל', body: 'נשבר הדוד', media_kind: null, property_id: 'p1', short_code: 'B17', label: 'Calea Victoriei 12, דירה 4' },
    { created_at: '2026-12-03T16:47:00Z', author_name: 'רון', body: 'השוכר רוצה להאריך', media_kind: null, property_id: 'p1', short_code: 'B17', label: 'Calea Victoriei 12, דירה 4' },
    { created_at: '2026-12-20T14:30:00Z', author_name: 'דנה', body: 'החשבונית', media_kind: 'image', property_id: null, media_url: 'https://x/a.jpg' },
  ], 'https://x/team-log');
  assert.equal(out.length, 4);
  assert.deepEqual(out[0], { kind: 'text', text: 'אהרון לוי · חודש אחרון · 3 הודעות' });
  assert.deepEqual(out[1], { kind: 'text', text: '3.12 18:47 · רון · ד B17\nהשוכר רוצה להאריך' });
  assert.deepEqual(out[2], { kind: 'media', media: 'image', url: 'https://x/a.jpg', caption: '20.12 16:30 · דנה · כללי\nהחשבונית' });
  assert.equal((out[3] as any).text, '27.12 09:12 · מיכאל · ד B17\nנשבר הדוד');
});

test('a long history sends the latest lines and points to the rest', () => {
  const many = Array.from({ length: 35 }, (_, i) => ({ created_at: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T10:${String(i).padStart(2, '0')}:00Z`, author_name: 'יוסי', body: `שורה ${i}`, media_kind: null, property_id: null }));
  const out = history('אהרון לוי', 30, many, 'https://x/team-log');
  assert.equal(out.length, 31);
  assert.ok((out[0] as any).text.includes('30 האחרונות למטה'));
});

test('a picture goes out as a picture, with its caption', () => {
  const p = payload('972500000001', { kind: 'media', media: 'image', url: 'https://x/a.jpg', caption: 'תמונה 1 · דנה · B17' }) as any;
  assert.equal(p.type, 'image');
  assert.deepEqual(p.image, { link: 'https://x/a.jpg', caption: 'תמונה 1 · דנה · B17' });
});

test('the search window is a link button (cta_url) with its own address', async () => {
  const { pickLink } = await import('./bot-logic.ts');
  const p = payload('972500000001', pickLink('https://x/pick?t=abc')) as any;
  assert.equal(p.interactive.type, 'cta_url');
  assert.equal(p.interactive.action.parameters.url, 'https://x/pick?t=abc');
  assert.ok(p.interactive.action.parameters.display_text.length <= 20);
});

test('a line goes to the others with who wrote, on whom and where; a picture as itself', async () => {
  const { notice, noticeTemplate } = await import('./bot-logic.ts');
  assert.deepEqual(notice('דנה', 'אהרון לוי', 'B17', 'הטכנאי בא', null, null), { kind: 'text', text: '*דנה* על *אהרון לוי* · B17\nהטכנאי בא' });
  assert.deepEqual(notice('דנה', 'אהרון לוי', 'כללי', 'החשבונית', 'image', 'https://x/a.jpg'),
    { kind: 'media', media: 'image', url: 'https://x/a.jpg', caption: '*דנה* על *אהרון לוי* · כללי\nהחשבונית' });
  const t = noticeTemplate('team_update', 'he', 'דנה', 'אהרון לוי', 'B17', 'שורה\nשנייה', null) as any;
  assert.deepEqual(t.params, ['דנה', 'אהרון לוי · B17', 'שורה שנייה']);
  const p = payload('972500000001', t) as any;
  assert.equal(p.type, 'template');
  assert.equal(p.template.components[0].parameters[2].text, 'שורה שנייה');
});

test('pinned menu: two buttons that send, and links that leave a draft (decision 329)', () => {
  const o = pinMenu('972557750300', ['יוסי']);
  assert.equal(o.kind, 'buttons');
  if (o.kind !== 'buttons') return;
  assert.deepEqual(o.buttons.map((b) => b.id), ['pin:cont', 'pin:recent']);
  assert.ok(o.text.includes(`https://wa.me/972557750300?text=${encodeURIComponent('חיפוש ')}`));
  assert.ok(o.text.includes(encodeURIComponent('פרטי יוסי ')));
  assert.ok(o.text.length <= 1024);
});

test('search, private and menu words', () => {
  assert.equal(searchOf('חיפוש נימני'), 'נימני');
  assert.equal(searchOf('חיפוש'), '');
  assert.equal(searchOf('חיפושית'), null);
  assert.deepEqual(privateOf('פרטי יוסי מה קורה?', ['יוסי']), { to: 'יוסי', rest: 'מה קורה?' });
  assert.deepEqual(privateOf('פ יוסי מה קורה?', ['יוסי']), { to: 'יוסי', rest: 'מה קורה?' });
  assert.deepEqual(privateOf('פ מה קורה?', ['יוסי']), { to: 'יוסי', rest: 'מה קורה?' });
  assert.equal(privateOf('פ מה קורה?', ['יוסי', 'דנה']), null);
  assert.equal(privateOf('פגישה מחר', ['יוסי']), null);
  assert.equal(privateOf('פרטים על הדירה', ['יוסי']), null);
  assert.ok(isMenu(' תפריט '));
  assert.equal(privateAuthor(privateNotice('דנה', 'שלום')), 'דנה');
  assert.equal(privateAuthor('*דנה* על *לקוח* · כללי'), null);
});

test('recent conversations: a list of up to 10, each opens its conversation', () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ party_id: `p${i}`, property_id: i % 2 ? `a${i}` : null, client: `לקוח ${i}`, place: i % 2 ? 'B17' : 'כללי', at: '2026-12-30T10:00:00Z' }));
  const o = recentList(items);
  assert.equal(o.kind, 'list');
  if (o.kind !== 'list') return;
  assert.equal(o.rows.length, 10);
  assert.equal(o.rows[0].id, 'r:p0:g');
  assert.equal(o.rows[1].id, 'r:p1:a1');
  assert.deepEqual(payload('972', { kind: 'reaction', message_id: 'wamid.x', emoji: '✅' }), { messaging_product: 'whatsapp', recipient_type: 'individual', to: '972', type: 'reaction', reaction: { message_id: 'wamid.x', emoji: '✅' } });
});

test('short words: ח searches, ה continues, א lists the recent ones', () => {
  assert.equal(searchOf('ח נימני'), 'נימני');
  assert.equal(searchOf('ח'), '');
  assert.equal(searchOf('חשבון חשמל'), null);
  assert.equal(continueOf('ה הדוד תוקן'), 'הדוד תוקן');
  assert.equal(continueOf('המשך'), '');
  assert.equal(continueOf('הדוד תוקן'), null);
  assert.ok(isRecent('א') && isRecent('אחרונות ') && !isRecent('אני בדירה'));
  const o = pinMenu('972557750300', ['יוסי']);
  assert.ok(o.kind === 'buttons' && o.text.length <= 1024 && o.text.includes('קיצורים'));
});

test('entering a conversation offers the client history', () => {
  const o = withHistory(inConversation('רפאל נימני', 'כללי ללקוח'));
  assert.equal(o.kind, 'buttons');
  assert.deepEqual(idsOf(o), ['h:1', 'h:7', 'h:30']);
  const t = inConversation('מנחם', 'ד 2113 · Courtyard by Marriott Batumi', 1);
  assert.ok(t.kind === 'text' && t.text.split('\n').some((l) => l === '📍 Courtyard by Marriott Batumi') && t.text.includes('\u200f📍 ד 2113'));
});

test('search words: a country, a city or a project, in Hebrew or English (decision 334)', () => {
  const ua = { ...apt(1, 'קייב'), country_code: 'UA', party_name: 'משה כהן' };
  const ro = { ...apt(2), party_name: 'דוד לוי' };
  const ge = { ...apt(3, 'בטומי'), country_code: 'GE', party_name: 'משה כהן' };
  const names = (a: Apartment) => (a === ge ? 'Alliance - Meroit Card yard' : '');
  const ids = (q: string) => matchApartments([ua, ro, ge], q, names).map((a) => a.property_id);
  assert.deepEqual(ids('אוקראינה'), ['p1']);
  assert.deepEqual(ids('Romania'), ['p2']);
  assert.deepEqual(ids('kyiv'), ['p1']);
  assert.deepEqual(ids('אליאנס'), ['p3']);
  assert.deepEqual(ids('alliance'), ['p3']);
  assert.deepEqual(ids('כהן גאורגיה'), ['p3']);
  assert.deepEqual(ids('כהן'), ['p1', 'p3']);
  assert.deepEqual(ids('שום דבר'), []);
});

test('typing mistakes still find (decision 337)', () => {
  assert.equal(close('רמניה', 'רומניה'), true);
  assert.equal(close('אוקרינה', 'אוקראינה'), true);
  assert.equal(close('בוקרשת', 'בוקרשט'), true);
  assert.equal(close('כהן', 'לוי'), false);
  assert.equal(close('קליימן', 'זלמן'), false);
  assert.equal(close('קליימן', 'קליינמן'), true);
  const ro = { ...apt(2), party_name: 'דוד לוי' };
  const ua = { ...apt(1, 'קייב'), country_code: 'UA', party_name: 'משה כהן' };
  assert.deepEqual(matchApartments([ua, ro], 'רמניה').map((a) => a.property_id), ['p2']);
  assert.deepEqual(matchApartments([ua, ro], 'לייק סיתי', (a) => (a === ua ? 'Lake city' : '')).map((a) => a.property_id), ['p1']);
  assert.deepEqual(matchApartments([ua, ro], 'כהנ').map((a) => a.property_id), ['p1']);
  const k = { ...apt(3), party_name: 'מנחם קליינמן' }, z = { ...apt(4), party_name: 'שלמה זלמן שיינברגר' }, k2 = { ...apt(5), party_name: 'קליינמנס' };
  assert.deepEqual(matchApartments([k, z], 'קליימן').map((a) => a.property_id), ['p3']);
  assert.deepEqual(matchApartments([k, z, k2], 'קליינמן').map((a) => a.property_id), ['p3']);
});

test('more than 10 found: pages of 9 with "more", and all in one text (decision 337)', () => {
  const list = Array.from({ length: 23 }, (_, i) => apt(i + 1, 'בוקרשט', String(i + 1)));
  const p1 = foundPage(list, 'נמצאו 23 דירות:');
  assert.equal(p1.kind, 'list');
  if (p1.kind !== 'list') return;
  assert.equal(p1.rows.length, 10);
  assert.equal(p1.rows.at(-1)!.id, 'more:9');
  const p3 = foundPage(list, 'x', 18);
  if (p3.kind !== 'list') return;
  assert.equal(p3.rows.length, 5);
  assert.ok(!p3.rows.some((r) => r.id.startsWith('more:')));
  const t = foundText(list);
  assert.ok(t.includes('*ד 23*'));
  assert.equal(foundPage(list.slice(0, 10), 'x').kind === 'list' && (foundPage(list.slice(0, 10), 'x') as any).rows.length, 10);
});
