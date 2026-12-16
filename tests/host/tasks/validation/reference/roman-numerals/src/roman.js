/**
 * Roman numerals for chapter and volume numbers.
 *
 * toRoman(n) -> string
 *   1. n must be a number (TypeError otherwise) and an integer from 1 to 3999 (RangeError
 *      otherwise, including NaN, 0, 4000 and 2.5).
 *   2. Returns the canonical uppercase form using subtractive pairs: IV, IX, XL, XC, CD, CM.
 *      Examples: 4 -> "IV", 14 -> "XIV", 1994 -> "MCMXCIV", 3999 -> "MMMCMXCIX".
 *
 * fromRoman(s) -> number
 *   3. s must be a string (TypeError otherwise).
 *   4. Letters are case-insensitive ("mcmxciv" is fine), but nothing else is tolerated:
 *      no surrounding or inner whitespace, no other characters.
 *   5. Only canonical numerals are accepted, i.e. exactly the strings toRoman can produce
 *      (in any letter case). "IIII", "VV", "IC", "IL", "XM", "VX", "IIV", "MMMM", "CMC" and
 *      "" are rejected. Rejections throw RangeError.
 *   6. fromRoman(toRoman(n)) === n for every n from 1 to 3999.
 */

const TABLE = [
  ['M', 1000], ['CM', 900], ['D', 500], ['CD', 400],
  ['C', 100], ['XC', 90], ['L', 50], ['XL', 40],
  ['X', 10], ['IX', 9], ['V', 5], ['IV', 4], ['I', 1],
];

const LETTER_VALUE = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

export function toRoman(n) {
  if (typeof n !== 'number') throw new TypeError('n must be a number');
  if (!Number.isInteger(n) || n < 1 || n > 3999) throw new RangeError('n must be an integer from 1 to 3999');
  let rest = n;
  let out = '';
  for (const [symbol, value] of TABLE) {
    while (rest >= value) {
      out += symbol;
      rest -= value;
    }
  }
  return out;
}

export function fromRoman(s) {
  if (typeof s !== 'string') throw new TypeError('s must be a string');
  const upper = s.toUpperCase();
  if (upper.length === 0 || !/^[IVXLCDM]+$/.test(upper) || upper.length !== s.length) {
    throw new RangeError(`not a Roman numeral: ${JSON.stringify(s)}`);
  }
  let total = 0;
  for (let i = 0; i < upper.length; i++) {
    const value = LETTER_VALUE[upper[i]];
    const next = LETTER_VALUE[upper[i + 1]] ?? 0;
    total += value < next ? -value : value;
  }
  if (total < 1 || total > 3999 || toRoman(total) !== upper) {
    throw new RangeError(`not a canonical Roman numeral: ${JSON.stringify(s)}`);
  }
  return total;
}
