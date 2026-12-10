// Alliance Palace's access form (decision 273): the owner allows a visitor into the apartment.
// The blank form (public/forms/alliance-access.docx) is filled here: its blanks, in order, are
// the owner's name, passport, phone and mail, the apartment, the visitor's name and passport (their
// phone and mail are taken out); then the period of the keys, and the date. Pure, tested.

export interface Person { name: string; passport: string; phone: string; email: string }
export interface AccessForm { owner: Person; apartment: string; visitor: Pick<Person, 'name' | 'passport'>; period: string; date: string }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const textOf = (p: string) => [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');

// One paragraph's text, with its blanks filled in order (an empty value keeps its blank),
// written into its first run; the other runs are emptied, so the paragraph keeps its look.
function fillParagraph(p: string, values: string[], edit: (t: string) => string = (t) => t): string {
  let i = 0;
  const text = edit(textOf(p)).replace(/_{2,}/g, (blank) => { const v = values[i++]; return v ? ` ${esc(v)} ` : blank; });
  let first = true;
  return p.replace(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g, () => {
    if (!first) return '<w:t></w:t>';
    first = false;
    return `<w:t xml:space="preserve">${text}</w:t>`;
  });
}

export function fillAccessXml(xml: string, f: AccessForm): string {
  return xml.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (p) => {
    const t = textOf(p);
    // The visitor's phone and mail are left out of the form: the office never has them (decision 273).
    if (t.includes('(Owner)')) return fillParagraph(p, [f.owner.name, f.owner.passport, f.owner.phone, f.owner.email, f.apartment, f.visitor.name, f.visitor.passport],
      (x) => x.replace(/(Mr\.\/Mrs\._+\s*passport\s*№_+)\s*;?\s*phone\s*№\s*_+\s*Mail:\s*_+\s*$/, '$1'));
    if (t.includes('access to the apartment keys')) return fillParagraph(p, [f.period]);
    if (/^\s*Date:\s*$/.test(t)) return p.replace(/(<w:t(?:\s[^>]*)?>)(:)(<\/w:t>)(?![\s\S]*<w:t)/, `$1: ${esc(f.date)}$3`);
    return p;
  });
}

// A visitor from a text (pasted, or read from a screenshot): "Dina Krukovich (passport number:
// MC 3416811)", with a phone or a mail if there are.
export function parseVisitor(text: string): Partial<Person> {
  const t = text.replace(/\s+/g, ' ').trim();
  const passport = /passport(?:\s*(?:number|no\.?|n[o°º]|№|#))?\s*[:\-]?\s*([A-Z]{0,3}\s?\d{5,10})/i.exec(t)?.[1]?.replace(/\s+/, ' ').toUpperCase();
  const email = /[\w.+-]+@[\w-]+\.[\w.-]+/.exec(t)?.[0];
  const phone = /\+?\d[\d\s-]{7,}\d/.exec(t.replace(/passport[^,;)]*/i, ''))?.[0]?.replace(/\s+/g, ' ');
  const name = /^([A-Za-z][A-Za-z'.\- ]{1,60}?)\s*(?:\(|,|passport|$)/i.exec(t)?.[1]?.trim();
  return { ...(name ? { name } : {}), ...(passport ? { passport } : {}), ...(phone ? { phone } : {}), ...(email ? { email } : {}) };
}
