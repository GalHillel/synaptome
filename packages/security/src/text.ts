const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\u202A-\u202E]/u;
const JOINED = '\\p{scx=Arab}\\p{scx=Syrc}\\p{scx=Deva}\\p{scx=Beng}\\p{scx=Guru}\\p{scx=Gujr}\\p{scx=Orya}\\p{scx=Taml}\\p{scx=Telu}\\p{scx=Knda}\\p{scx=Mlym}\\p{scx=Sinh}\\p{scx=Khmr}\\p{scx=Mymr}\\p{scx=Tibt}\\p{scx=Mong}';
const EXPECTED: RegExp[] = [
  /^\uFEFF/gu,
  /(?<=['"`^[/])\uFEFF(?=['"`\]/])/gu,
  /[\u200E\u200F\u061C\u00AD]/gu,
  /(?<=\u{1F3F4})[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{3,6}\u{E007F}/gu,
  /(?<=[\p{Emoji}\p{S}\p{Po}])[\uFE0E\uFE0F]/gu,
  /(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}])\u200D(?=\p{Extended_Pictographic})/gu,
  /(?<=\p{sc=Han})[\uFE00-\uFE02\u{E0100}-\u{E01EF}]/gu,
  /(?<=\p{sc=Mong})[\u180B-\u180F]/gu,
  new RegExp(`(?<=[${JOINED}])[\\u200C\\u200D](?!\\p{Default_Ignorable_Code_Point})`, 'gu'),
  /(?<=[\p{sc=Thai}\p{sc=Laoo}\p{sc=Khmr}\p{sc=Mymr}])\u200B(?!\p{Default_Ignorable_Code_Point})/gu,
];

const LOOKALIKE: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', к: 'k', і: 'i', ј: 'j', ѕ: 's', һ: 'h', ԁ: 'd', ԛ: 'q', ԝ: 'w', ӏ: 'l', ᴦ: 'r', ո: 'n', օ: 'o', ս: 'u', հ: 'h', ց: 'g',
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', І: 'I', Ј: 'J', Ѕ: 'S', Ԍ: 'G', Ԛ: 'Q', Ԝ: 'W',
  α: 'a', ο: 'o', ν: 'v', ρ: 'p', ι: 'i', υ: 'u', κ: 'k', τ: 't', χ: 'x', γ: 'y', η: 'n', ε: 'e', ω: 'w',
  Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X',
  ı: 'i', ɡ: 'g', ɑ: 'a', ɩ: 'i', ʟ: 'L', ɪ: 'i', ɴ: 'n', ʀ: 'r', ꜱ: 's', ᴀ: 'a', ᴄ: 'c', ᴅ: 'd', ᴇ: 'e', ɢ: 'g', ᴏ: 'o', ᴛ: 't', ᴜ: 'u', ᴠ: 'v', ᴡ: 'w',
};
const LOOKALIKES = new RegExp(`[${Object.keys(LOOKALIKE).join('')}]`, 'gu');

const oneLine = (code: number) => (code < 32 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? ' ' : String.fromCodePoint(code));

export function plainText(text: string): string {
  return text
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => oneLine(parseInt(hex, 16)))
    .replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (_, hex, dec) => oneLine(hex ? parseInt(hex, 16) : Number(dec)))
    .replace(IGNORABLE, '')
    .normalize('NFKD')
    .replace(/[łŁđĐøØı]/g, (c) => 'lLdDoOi'['łŁđĐøØı'.indexOf(c)])
    .replace(/([\p{sc=Latn}\p{sc=Grek}\p{sc=Cyrl}\p{sc=Hebr}\p{sc=Arab}])\p{Mn}+/gu, '$1')
    .normalize('NFC');
}

export const latinLookalikes = (plain: string) => plain.replace(LOOKALIKES, (c) => LOOKALIKE[c]);

export function hiddenCharacterLines(text: string): number[] {
  if (!HIDDEN.test(text)) return [];
  const visible = EXPECTED.reduce((t, re) => t.replace(re, ''), text);
  return visible.split('\n').flatMap((line, i) => (HIDDEN.test(line) ? [i + 1] : []));
}

export const printable = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\p{Default_Ignorable_Code_Point}\u202A-\u202E]/gu, ' ').trim().slice(0, 160);
