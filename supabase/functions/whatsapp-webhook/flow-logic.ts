// The team bot's WhatsApp form (decision 313): pure parts, tested in Node.
// A WhatsApp Flow is a native screen inside WhatsApp. Ours has three screens: SEARCH (type part of
// a client's name, an address or an apartment code), RESULTS (up to 20 matches: clients and
// apartments) and APTS (one client's apartments and "general for the client"). Every Next goes to
// our endpoint (whatsapp-webhook?flow=1), encrypted as Meta requires.

export type Pair = { party_id: string; party_name: string; property_id: string; short_code: string | null; label: string; city: string; country_code: string };
export type Item = { id: string; title: string; description?: string };

const MAX = 20;                       // RadioButtonsGroup holds at most 20 options
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const norm = (s: string) => s.toLowerCase().replace(/[\s\-–,.'"״׳]+/g, ' ').trim();

export const aptTitle = (p: Pair) => cut(p.short_code ? `${p.short_code} · ${p.label}` : p.label, 30);

/** What a search finds: an exact apartment code, or clients and apartments that contain the words. */
export function search(pairs: Pair[], q: string): { code?: Pair; items: Item[]; more: boolean } {
  const t = norm(q);
  const code = pairs.find((p) => p.short_code && p.short_code.toLowerCase() === t.replace(/\s/g, ''));
  if (code) return { code, items: [], more: false };
  const words = t.split(' ').filter(Boolean);
  const has = (s: string) => { const n = norm(s); return words.every((w) => n.includes(w)); };
  const clients = new Map<string, { name: string; n: number; cities: Set<string> }>();
  const apts: Pair[] = [];
  for (const p of pairs) {
    if (has(p.party_name)) {
      const c = clients.get(p.party_id) ?? { name: p.party_name, n: 0, cities: new Set<string>() };
      c.n++; c.cities.add(p.city); clients.set(p.party_id, c);
    } else if (has(`${p.short_code ?? ''} ${p.label} ${p.city}`)) apts.push(p);
  }
  const items: Item[] = [
    ...[...clients].sort((a, b) => a[1].name.localeCompare(b[1].name, 'he')).map(([id, c]) => ({
      id: `c:${id}`, title: cut(c.name, 30), description: `${c.n === 1 ? 'דירה אחת' : `${c.n} דירות`} · ${[...c.cities].join(', ')}`,
    })),
    ...apts.map((p) => ({ id: `a:${p.property_id}`, title: aptTitle(p), description: p.party_name })),
  ];
  return { items: items.slice(0, MAX), more: items.length > MAX };
}

/** The apartments the member wrote about lately, newest first. */
export function recent(pairs: Pair[], propertyIds: string[]): Item[] {
  const out: Item[] = [];
  for (const id of [...new Set(propertyIds)]) {
    const p = pairs.find((x) => x.property_id === id);
    if (p) out.push({ id: `a:${p.property_id}`, title: aptTitle(p), description: p.party_name });
    if (out.length >= 8) break;
  }
  return out;
}

/** One client's apartments, and "general for the client" last. */
export function apartments(pairs: Pair[], party: string): Item[] {
  const mine = pairs.filter((p) => p.party_id === party);
  return [
    ...mine.slice(0, MAX - 1).map((p) => ({ id: `a:${p.property_id}`, title: aptTitle(p), description: p.city })),
    { id: 'general', title: 'כללי ללקוח', description: 'לא על דירה מסוימת' },
  ];
}

export const FLOW_JSON = {
  version: '6.0',
  data_api_version: '3.0',
  routing_model: { SEARCH: ['RESULTS', 'APTS'], RESULTS: ['APTS'], APTS: [] },
  screens: [
    {
      id: 'SEARCH', title: 'שיוך הודעה',
      data: { intro: { type: 'string', __example__: 'הודעה אחת ממתינה: "נשבר הדוד"' } },
      layout: { type: 'SingleColumnLayout', children: [
        { type: 'TextBody', text: '${data.intro}' },
        { type: 'TextInput', name: 'q', label: 'שם, כתובת או קוד', required: false, 'helper-text': 'ריק: הדירות האחרונות שלך' },
        { type: 'Footer', label: 'חיפוש', 'on-click-action': { name: 'data_exchange', payload: { step: 'search', q: '${form.q}' } } },
      ] },
    },
    {
      id: 'RESULTS', title: 'בחר לקוח או דירה', terminal: true,
      data: {
        heading: { type: 'string', __example__: 'נמצאו 2' },
        items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' } } },
          __example__: [{ id: 'c:1', title: 'אהרון לוי', description: '3 דירות · בוקרשט' }] },
      },
      layout: { type: 'SingleColumnLayout', children: [
        { type: 'TextSubheading', text: '${data.heading}' },
        { type: 'RadioButtonsGroup', name: 'pick', label: 'בחר', required: true, 'data-source': '${data.items}' },
        { type: 'Footer', label: 'המשך', 'on-click-action': { name: 'data_exchange', payload: { step: 'pick', pick: '${form.pick}' } } },
      ] },
    },
    {
      id: 'APTS', title: 'על איזו דירה?', terminal: true,
      data: {
        client: { type: 'string', __example__: 'אהרון לוי' },
        party: { type: 'string', __example__: '1' },
        items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' } } },
          __example__: [{ id: 'general', title: 'כללי ללקוח', description: 'לא על דירה מסוימת' }] },
      },
      layout: { type: 'SingleColumnLayout', children: [
        { type: 'TextSubheading', text: '${data.client}' },
        { type: 'RadioButtonsGroup', name: 'apt', label: 'דירה', required: true, 'data-source': '${data.items}' },
        { type: 'Footer', label: 'שמירה', 'on-click-action': { name: 'data_exchange', payload: { step: 'apt', party: '${data.party}', apt: '${form.apt}' } } },
      ] },
    },
  ],
};

// --- Encryption (Meta's Flows endpoint scheme): RSA-OAEP-SHA256 wraps a 128-bit AES key; the body is
// AES-GCM with the tag at the end; the answer uses the same key with every IV byte flipped. -------
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const unb64 = (u: Uint8Array) => { let s = ''; for (const b of u) s += String.fromCharCode(b); return btoa(s); };

export async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const der = b64(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']);
}

export async function decryptRequest(body: { encrypted_flow_data: string; encrypted_aes_key: string; initial_vector: string }, key: CryptoKey) {
  const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, key, b64(body.encrypted_aes_key)));
  const aes = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const iv = b64(body.initial_vector);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, aes, b64(body.encrypted_flow_data));
  return { req: JSON.parse(new TextDecoder().decode(plain)), aes, iv };
}

export async function encryptResponse(obj: unknown, aes: CryptoKey, iv: Uint8Array): Promise<string> {
  const flipped = iv.map((b) => b ^ 0xff);
  const out = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: flipped, tagLength: 128 }, aes, new TextEncoder().encode(JSON.stringify(obj)));
  return unb64(new Uint8Array(out));
}

export async function publicKeyPem(privatePem: string): Promise<string> {
  // The public key from the private one: import as extractable, export the JWK's n/e as SPKI.
  const der = b64(privatePem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
  const k = await crypto.subtle.importKey('pkcs8', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['decrypt']);
  const jwk = await crypto.subtle.exportKey('jwk', k);
  const pub = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RSA-OAEP-256', ext: true }, { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['encrypt']);
  const spki = unb64(new Uint8Array(await crypto.subtle.exportKey('spki', pub)));
  return `-----BEGIN PUBLIC KEY-----\n${spki.match(/.{1,64}/g)!.join('\n')}\n-----END PUBLIC KEY-----`;
}
