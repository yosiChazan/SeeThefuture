// Items that managers buy for apartments, with how they are written in the reports (decision 328).
// Searching "מזרן" in a property's movements also finds "матрас", "saltea" and "mattress".
// Each word is a part of a word (matched with ilike), short enough to catch its forms.

export const ITEMS: { he: string; words: string[] }[] = [
  { he: 'מזרן', words: ['מזרן', 'מזרנ', 'mattress', 'матрас', 'матрац', 'saltea', 'saltele', 'მატრას', 'στρώμα', 'στρωμα'] },
  { he: 'מיטה', words: ['מיטה', 'מטה', 'bed', 'кроват', 'ліжк', 'pat ', 'paturi', 'საწოლ', 'κρεβάτ', 'κρεβατ'] },
  { he: 'ספה', words: ['ספה', 'sofa', 'couch', 'диван', 'canapea', 'დივან', 'καναπ'] },
  { he: 'ארון', words: ['ארון', 'wardrobe', 'closet', 'cabinet', 'шкаф', 'шаф', 'dulap', 'კარად', 'ντουλάπ'] },
  { he: 'כיסא', words: ['כיסא', 'כסא', 'chair', 'стул', 'стілець', 'стільц', 'scaun', 'სკამ', 'καρέκλ'] },
  { he: 'שולחן', words: ['שולחן', 'table', 'стол', 'стіл', 'masa', 'მაგიდ', 'τραπέζ'] },
  { he: 'מקרר', words: ['מקרר', 'fridge', 'refrigerator', 'холодильн', 'frigider', 'მაცივარ', 'ψυγε'] },
  { he: 'מכונת כביסה', words: ['כביסה', 'washing machine', 'washer', 'стиральн', 'пральн', 'masina de spalat', 'mașina de spălat', 'მანქანა', 'πλυντήρ'] },
  { he: 'מדיח כלים', words: ['מדיח', 'dishwasher', 'посудомо', 'masina de vase', 'mașina de vase', 'πλυντήριο πιάτ'] },
  { he: 'דוד מים', words: ['דוד', 'boiler', 'water heater', 'бойлер', 'водонагрев', 'водонагрів', 'boiler', 'centrala', 'centrală', 'ბოილერ', 'θερμοσίφων', 'θερμοσιφων'] },
  { he: 'מזגן', words: ['מזגן', 'air condition', 'a/c', 'кондиционер', 'кондиціонер', 'aer condiționat', 'aer conditionat', 'კონდიციონერ', 'κλιματιστ'] },
  { he: 'טלוויזיה', words: ['טלוויזיה', 'טלויזיה', 'tv', 'television', 'телевизор', 'телевізор', 'televizor', 'ტელევიზორ', 'τηλεόρασ'] },
  { he: 'תנור', words: ['תנור', 'oven', 'духов', 'cuptor', 'ღუმელ', 'φούρν'] },
  { he: 'כיריים', words: ['כיריים', 'stove', 'cooktop', 'hob', 'плита', 'плиту', 'плити', 'aragaz', 'plită', 'plita', 'κουζίν'] },
  { he: 'מיקרוגל', words: ['מיקרוגל', 'microwave', 'микроволн', 'мікрохвил', 'microunde', 'მიკროტალღ', 'μικροκυμάτ'] },
  { he: 'קומקום', words: ['קומקום', 'kettle', 'чайник', 'fierbător', 'fierbator', 'ჩაიდან', 'βραστήρ'] },
  { he: 'ברז', words: ['ברז', 'faucet', 'tap', 'mixer', 'смесител', 'змішувач', 'кран', 'baterie', 'robinet', 'ონკან', 'μπαταρία', 'βρύση'] },
  { he: 'אסלה', words: ['אסלה', 'toilet', 'унитаз', 'унітаз', 'vas wc', 'toaleta', 'toaletă', 'უნიტაზ', 'λεκάνη'] },
  { he: 'מקלחון', words: ['מקלחון', 'shower cabin', 'душев', 'душова', 'cabina de dus', 'cabină de duș', 'καμπίνα'] },
  { he: 'אמבטיה', words: ['אמבטיה', 'bathtub', 'ванн', 'cadă', 'cada ', 'აბაზან', 'μπανιέρ'] },
  { he: 'וילון', words: ['וילון', 'curtain', 'blind', 'штор', 'занавес', 'фіранк', 'жалюзі', 'жалюзи', 'perdea', 'perdele', 'draperi', 'ფარდ', 'κουρτίν'] },
  { he: 'מנעול', words: ['מנעול', 'lock', 'замок', 'замк', 'yala', 'încuietoare', 'საკეტ', 'κλειδαρι'] },
  { he: 'דלת', words: ['דלת', 'door', 'двер', 'usa ', 'ușa', 'ușă', 'πόρτ'] },
  { he: 'חלון', words: ['חלון', 'window', 'окн', 'вікн', 'fereastr', 'geam', 'ფანჯარ', 'παράθυρ'] },
  { he: 'מנורה', words: ['מנורה', 'נורה', 'lamp', 'bulb', 'light', 'ламп', 'светильник', 'світильник', 'lustr', 'bec', 'lampă', 'ნათურ', 'λάμπ', 'φωτιστικ'] },
  { he: 'רדיאטור', words: ['רדיאטור', 'radiator', 'heater', 'батаре', 'радиатор', 'радіатор', 'calorifer', 'რადიატორ', 'καλοριφέρ'] },
  { he: 'שואב אבק', words: ['שואב', 'vacuum', 'пылесос', 'пилосос', 'aspirator', 'მტვერსასრუტ', 'ηλεκτρική σκούπα'] },
  { he: 'מצעים', words: ['מצעים', 'מצעי', 'bedding', 'linen', 'sheet', 'белье', 'білизн', 'постел', 'lenjerie', 'თეთრეულ', 'σεντόν'] },
  { he: 'כרית', words: ['כרית', 'pillow', 'подушк', 'pernă', 'perna', 'ბალიშ', 'μαξιλάρ'] },
  { he: 'שמיכה', words: ['שמיכה', 'blanket', 'duvet', 'одеял', 'ковдр', 'plapum', 'pătur', 'საბან', 'κουβέρτ', 'πάπλωμα'] },
  { he: 'שטיח', words: ['שטיח', 'carpet', 'rug', 'ковер', 'ковёр', 'килим', 'covor', 'ხალიჩ', 'χαλί'] },
  { he: 'מראה', words: ['מראה', 'mirror', 'зеркал', 'дзеркал', 'oglind', 'სარკე', 'καθρέφτ'] },
  { he: 'מייבש', words: ['מייבש', 'dryer', 'сушил', 'сушарк', 'uscător', 'uscator', 'στεγνωτήρ'] },
  { he: 'גלאי עשן', words: ['גלאי', 'smoke detector', 'детектор', 'датчик дыма', 'detector', 'ανιχνευτ'] },
];

// Lower case, and Hebrew final letters as their plain form, so "מזרנים" still names "מזרן".
const FINALS: Record<string, string> = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
const norm = (s: string) => s.toLowerCase().replace(/[ךםןףץ]/g, (c) => FINALS[c]);

// The words to look for: those of every item the query names (in any language), else the query itself.
export function searchWords(query: string): { item: string | null; words: string[] } {
  const q = norm(query.trim());
  if (q.length < 2) return { item: null, words: [] };
  const hits = ITEMS.filter((i) => norm(i.he) === q || i.words.some((w) => { const x = norm(w).trim(); return x.length >= 3 && (q.includes(x) || (q.length >= 3 && x.startsWith(q))); }));
  if (!hits.length) return { item: null, words: [q] };
  return { item: hits.map((h) => h.he).join(', '), words: [...new Set([q, ...hits.flatMap((h) => h.words.map((w) => norm(w)))])] };
}

// The same test as the database (ilike '%word%'), for a description already loaded.
export const mentions = (text: string, words: string[]) => { const t = norm(text); return words.some((w) => t.includes(w)); };
