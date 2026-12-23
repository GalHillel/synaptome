import source from '../data/lexicon.json';

interface Entry {
  script: string;
  prefixes: string;
  verbPrefixes: string;
  suffixes: string[];
  verbs: Record<string, string>;
  words: Record<string, string>;
  phrases: Record<string, string>;
  skip: string;
}

export const PHRASE_WORDS = 4;

const FINAL_FORMS: Record<string, string> = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };
const plain = (word: string) => word.normalize('NFKD').replace(/[\u0591-\u05C7"'׳״]/g, '').replace(/[ךםןףץ]/g, (c) => FINAL_FORMS[c]);

export class Lexicon {
  readonly script: RegExp;
  private readonly exact = new Map<string, string>();
  private readonly stems = new Map<string, string>();
  private readonly verbs = new Map<string, string>();
  private readonly phrases = new Map<string, string>();
  private readonly suffixes: string[];

  constructor(private readonly entry: Entry) {
    this.script = new RegExp(`\\p{Script=${entry.script}}`, 'u');
    this.suffixes = entry.suffixes.map(plain);
    for (const word of entry.skip.split(' ')) this.exact.set(plain(word), '');
    for (const [english, words] of Object.entries(entry.words)) {
      for (const word of words.split(' ')) {
        this.exact.set(plain(word), english);
        if (!this.stems.has(this.stem(plain(word)))) this.stems.set(this.stem(plain(word)), english);
      }
    }
    for (const [english, words] of Object.entries(entry.verbs)) for (const word of words.split(' ')) this.verbs.set(plain(word), english);
    for (const [english, forms] of Object.entries(entry.phrases)) for (const form of forms.split('|')) this.phrases.set(form.split(' ').map((w) => this.root(w)).join(' '), english);
  }

  private stem(word: string): string {
    const suffix = this.suffixes.find((s) => word.endsWith(s) && word.length - s.length >= 3);
    return suffix ? word.slice(0, -suffix.length) : word;
  }

  private forms(word: string, prefixes: string, most: number): string[] {
    const out = [word];
    for (let i = 0; i < most && word.length - i > 3 && prefixes.includes(word[i]); i++) out.push(word.slice(i + 1));
    return out;
  }

  private root(word: string): string {
    return this.stem(plain(word).replace(/^ה(?=.{3})/, ''));
  }

  word(word: string): string | null {
    const text = plain(word);
    const whole = this.exact.get(text) ?? this.verbs.get(text);
    if (whole !== undefined) return whole;
    const verbForms = this.forms(text, this.entry.prefixes, 1).flatMap((form) => this.forms(form, this.entry.verbPrefixes, 1));
    for (const form of verbForms) for (const candidate of [form, form.replace(/[יו]$/, '')]) if (this.verbs.has(candidate)) return this.verbs.get(candidate)!;
    const nounForms = this.forms(text, this.entry.prefixes, 3);
    for (const form of nounForms) if (this.exact.has(form)) return this.exact.get(form)!;
    for (const form of nounForms) if (this.stems.has(this.stem(form))) return this.stems.get(this.stem(form))!;
    return null;
  }

  phrase(words: string[]): { english: string; length: number } | null {
    for (let length = Math.min(PHRASE_WORDS, words.length); length > 1; length--) {
      const roots = words.slice(0, length).map((w) => this.root(w));
      const starts = [roots[0], ...this.forms(plain(words[0]), this.entry.prefixes, 3).slice(1).map((w) => this.stem(w))];
      for (const start of starts) {
        const english = this.phrases.get([start, ...roots.slice(1)].join(' ')) ?? this.phrases.get([start, ...words.slice(1, length).map((w) => this.root(this.forms(plain(w), this.entry.prefixes, 1).at(-1)!))].join(' '));
        if (english) return { english, length };
      }
    }
    return null;
  }
}

export const LEXICONS = Object.values(source as Record<string, Entry>).map((entry) => new Lexicon(entry));
