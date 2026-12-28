import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, publicEncrypt, constants, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { FLOW_JSON, apartments, decryptRequest, encryptResponse, importPrivateKey, publicKeyPem, recent, search, type Pair } from './flow-logic.ts';

const pair = (i: number, party: string, name: string, code: string | null = null, city = 'בוקרשט'): Pair => ({
  party_id: party, party_name: name, property_id: `p${i}`, short_code: code, label: `Calea Victoriei ${i}`, city, country_code: 'RO',
});
const pairs = [pair(1, 'c1', 'אהרון לוי', 'B17'), pair(2, 'c1', 'אהרון לוי'), pair(3, 'c2', 'משה כהן', null, 'טביליסי'), pair(4, 'c3', 'רות לוינסון')];

test('a client name finds the client once, with the number of apartments', () => {
  const r = search(pairs, 'אהרון');
  assert.deepEqual(r.items, [{ id: 'c:c1', title: 'אהרון לוי', description: '2 דירות · בוקרשט' }]);
});

test('part of a name finds every client that has it', () => {
  assert.deepEqual(search(pairs, 'לוי').items.map((i) => i.id), ['c:c1', 'c:c3']);
});

test('an exact apartment code is chosen at once, in any case', () => {
  assert.equal(search(pairs, 'b17').code?.property_id, 'p1');
});

test('an address or a city finds apartments, with their client', () => {
  assert.deepEqual(search(pairs, 'טביליסי').items, [{ id: 'a:p3', title: 'Calea Victoriei 3', description: 'משה כהן' }]);
});

test('at most 20 results, and it says there are more', () => {
  const many = Array.from({ length: 30 }, (_, i) => pair(i, `c${i}`, `לקוח ${i}`));
  const r = search(many, 'לקוח');
  assert.equal(r.items.length, 20);
  assert.ok(r.more);
});

test('recent apartments come once each, newest first', () => {
  assert.deepEqual(recent(pairs, ['p3', 'p1', 'p3', 'gone']).map((i) => i.id), ['a:p3', 'a:p1']);
});

test("a client's apartments end with general for the client", () => {
  assert.deepEqual(apartments(pairs, 'c1').map((i) => i.id), ['a:p1', 'a:p2', 'general']);
  assert.equal(apartments(pairs, 'c1')[0].title, 'B17 · Calea Victoriei 1');
});

test('the form: every screen the endpoint returns is in the routing model', () => {
  assert.deepEqual(FLOW_JSON.screens.map((s) => s.id), ['SEARCH', 'RESULTS', 'APTS']);
  assert.deepEqual(Object.keys(FLOW_JSON.routing_model), ['SEARCH', 'RESULTS', 'APTS']);
});

test("Meta's encryption: a request decrypts, and the answer decrypts with the flipped IV", async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  // What WhatsApp sends.
  const aes = randomBytes(16), iv = randomBytes(16);
  const c = createCipheriv('aes-128-gcm', aes, iv);
  const data = Buffer.concat([c.update(JSON.stringify({ version: '3.0', action: 'ping' })), c.final(), c.getAuthTag()]);
  const body = {
    encrypted_aes_key: publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aes).toString('base64'),
    encrypted_flow_data: data.toString('base64'), initial_vector: iv.toString('base64'),
  };
  const dec = await decryptRequest(body, await importPrivateKey(pem));
  assert.equal(dec.req.action, 'ping');
  // What WhatsApp does with our answer.
  const out = Buffer.from(await encryptResponse({ data: { status: 'active' } }, dec.aes, dec.iv), 'base64');
  const d = createDecipheriv('aes-128-gcm', aes, Buffer.from(iv.map((b) => b ^ 0xff)));
  d.setAuthTag(out.subarray(-16));
  assert.deepEqual(JSON.parse(Buffer.concat([d.update(out.subarray(0, -16)), d.final()]).toString()), { data: { status: 'active' } });
  // The public key we give Meta is the one that matches.
  assert.equal((await publicKeyPem(pem)).replace(/\s/g, ''), publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/\s/g, ''));
});
