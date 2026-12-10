// A passport's machine-readable zone (ICAO 9303, TD3): the two lines of 44 characters at the
// bottom of the photo page. Reading it, not the whole page, is what makes a phone photo usable
// (decision 273): the letters are fixed, and the check digits tell a right reading from a wrong
// one. Pure, tested; the image side is in passportOcr.ts.

export interface Mrz { surname: string; given: string; passport: string; nationality: string; birth: string; expiry: string; checked: boolean }

const VALUE = (c: string) => (c === '<' ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55);
export const checkDigit = (s: string) => String([...s].reduce((sum, c, i) => sum + VALUE(c) * [7, 3, 1][i % 3], 0) % 10);

// What OCR confuses, both ways: a digit where a letter is due, and back.
const TO_DIGIT: Record<string, string> = { O: '0', Q: '0', D: '0', U: '0', I: '1', L: '1', T: '1', Z: '2', S: '5', B: '8', G: '6', A: '4' };
const TO_LETTER: Record<string, string> = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 8: 'B', 6: 'G', 4: 'A' };
const digits = (s: string) => [...s].map((c) => TO_DIGIT[c] ?? c).join('');
const letters = (s: string) => [...s].map((c) => TO_LETTER[c] ?? c).join('');

// A passport number with its check digit. Passport numbers mix letters and digits, so each
// character the OCR may have confused is tried both ways; the check digit decides.
function passportNumber(field: string, check: string): { value: string; ok: boolean } {
  const c = digits(check);
  const options = [...field].map((ch) => [...new Set([ch, TO_DIGIT[ch], TO_LETTER[ch]].filter(Boolean))] as string[]);
  const combos = options.reduce((n, o) => n * o.length, 1);
  if (combos <= 4096) {
    const found: string[] = [];
    const walk = (i: number, acc: string) => {
      if (i === options.length) { if (checkDigit(acc) === c) found.push(acc); return; }
      for (const o of options[i]) walk(i + 1, acc + o);
    };
    walk(0, '');
    // Fewest changes from what was read: the likeliest.
    const changes = (s: string) => [...s].filter((ch, i) => ch !== field[i]).length;
    found.sort((a, b) => changes(a) - changes(b));
    if (found.length) return { value: found[0], ok: true };
  }
  return { value: field, ok: false };
}

const clean = (line: string) => line.toUpperCase().replace(/\s+/g, '').replace(/[«‹]/g, '<').replace(/[^A-Z0-9<]/g, '<');

// The MRZ in any OCR text: the line that starts with P and the one after it.
export function parseMrz(text: string): Mrz | null {
  const lines = text.split(/\n/).map(clean).filter((l) => l.length >= 20);
  for (let i = 0; i < lines.length - 1; i++) {
    // Line 1 has the names, with '<<' in it; its P may be misread, then line 2's check digits decide.
    const l1 = /P[A-Z<0-9][A-Z<0-9]{3}([A-Z0-9<]+)/.exec(lines[i]);
    if (!lines[i].includes('<<')) continue;
    // Line 2: number(9) check nationality(3) birth(6) check sex expiry(6) check. OCR may put a
    // stray character or two before it, so each start is tried and the one the check digits
    // like best is taken.
    let best: { score: number; num: { value: string; ok: boolean }; nat: string; birth: string; expiry: string; ok: boolean } | null = null;
    // A character the OCR doubled is found the same way: each one left out in turn.
    const read = lines[i + 1];
    const variants = [{ l2: read, cost: 0 }, ...[...Array(Math.min(31, read.length)).keys()].map((d) => ({ l2: read.slice(0, d) + read.slice(d + 1), cost: 0.3 }))];
    for (const { l2, cost } of variants) for (let k = 0; k <= Math.min(4, l2.length - 28); k++) {
      const m = /^([A-Z0-9<]{9})([A-Z0-9<])([A-Z0-9<]{3})([A-Z0-9<]{6})([A-Z0-9<])([A-Z0-9<])([A-Z0-9<]{6})([A-Z0-9<])/.exec(l2.slice(k));
      if (!m) continue;
      const num = passportNumber(m[1].replace(/<+$/, ''), m[2]);
      const birth = digits(m[4]), expiry = digits(m[7]);
      const bOk = checkDigit(birth) === digits(m[5]), eOk = checkDigit(expiry) === digits(m[8]);
      // The last digit checks the whole line, so a number "repaired" into a wrong one is caught.
      const full = l2.slice(k, k + 44);
      // An optional field that is mostly fillers is all fillers: a stray mark there is the OCR's.
      const personal = full.slice(28, 43), fillers = (personal.match(/</g) ?? []).length >= 10 ? '<'.repeat(15) : personal;
      // A line read with a shift or a cut must prove itself by the whole-line digit too.
      const composite = (full.length < 44 && !k && !cost) || [personal, fillers].some((p) => checkDigit(num.value.padEnd(9, '<') + digits(m[2]) + birth + digits(m[5]) + expiry + digits(m[8]) + p) === digits(full[43] ?? ''));
      const score = +num.ok + +bOk + +eOk + +composite - k / 10 - cost;
      if (!best || score > best.score) best = { score, num, nat: letters(m[3]).replace(/</g, ''), birth, expiry, ok: num.ok && bOk && eOk && composite };
    }
    if (!best || (!l1 && !best.ok)) continue;
    // Names: after the issuing country (P<ISR), surname<<given<names, '<' between words; digits in
    // a name are misread letters.
    const nat = best.nat.length === 3 ? lines[i].slice(0, 9).indexOf(best.nat) : -1;
    const start = nat >= 0 ? nat + 3 : l1 ? lines[i].indexOf(l1[0]) + 5 : 5;
    // The fillers end the names; misread, they come out as runs of C, L or K.
    const names = letters(lines[i].slice(start)).replace(/(<{3}|[CLK]{3}).*$/, '').replace(/<+$/, '');
    const [surname, given = ''] = names.split(/<{2,}/);
    const words = (s: string) => s.split('<').filter((w) => w.length > 0 && !/^[KC]+$/.test(w)).join(' ');
    return {
      surname: words(surname), given: words(given), passport: best.num.value.replace(/</g, ''),
      nationality: best.nat, birth: best.birth, expiry: best.expiry, checked: best.ok,
    };
  }
  return null;
}

const title = (s: string) => s.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (_, a, b) => a + b.toUpperCase());
// As the form wants it: "Shmuel Frankel".
export const mrzName = (m: Mrz) => title([m.given, m.surname].filter(Boolean).join(' '));
