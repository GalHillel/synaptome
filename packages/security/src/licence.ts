const LICENCE_SIGNATURES: [string, RegExp[]][] = [
  ['Apache-2.0', [/^\s*Apache License\s+Version 2\.0\b|TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION|Licensed under the Apache License, Version 2\.0/im]],
  ['MIT', [/Permission is hereby granted, free of charge, to any person obtaining a copy/i]],
  ['BSD-4-Clause', [/Redistribution and use in source and binary forms/i, /All advertising materials mentioning/i]],
  ['BSD-3-Clause', [/Redistribution and use in source and binary forms/i, /Neither the name/i]],
  ['BSD-2-Clause', [/Redistribution and use in source and binary forms/i]],
  ['ISC', [/Permission to use, copy, modify, and\/or distribute this software/i]],
  ['MPL-2.0', [/^[ \t#*]*Mozilla Public License,? (v\. ?|Version )2\.0/im]],
  ['AGPL-3.0', [/^[ \t#*]*GNU AFFERO GENERAL PUBLIC LICENSE[\s#*]+Version 3|under the terms of the GNU Affero General Public License\b[^.]{0,200}version 3/im]],
  ['LGPL-2.1', [/^[ \t#*]*GNU LESSER GENERAL PUBLIC LICENSE[\s#*]+Version 2\.1|under the terms of the GNU Lesser General Public License\b[^.]{0,200}version 2\.1/im]],
  ['LGPL-2.0', [/^[ \t#*]*GNU LIBRARY GENERAL PUBLIC LICENSE[\s#*]+Version 2/im]],
  ['LGPL-3.0', [/^[ \t#*]*GNU LESSER GENERAL PUBLIC LICENSE[\s#*]+Version 3|under the terms of the GNU Lesser General Public License\b[^.]{0,200}version 3/im]],
  ['GPL-3.0', [/^[ \t#*]*GNU GENERAL PUBLIC LICENSE[\s#*]+Version 3|under the terms of the GNU General Public License\b[^.]{0,200}version 3/im]],
  ['GPL-2.0', [/^[ \t#*]*GNU GENERAL PUBLIC LICENSE[\s#*]+Version 2|under the terms of the GNU General Public License\b[^.]{0,200}version 2/im]],
  ['BSL-1.0', [/Boost Software License - Version 1\.0/i]],
  ['Zlib', [/provided 'as-is', without any express or implied\s+warranty/i, /Permission is granted to anyone to use this software for any purpose/i]],
  ['EPL-2.0', [/^[ \t#*]*Eclipse Public License - v 2\.0/im]],
  ['CC0-1.0', [/^[ \t#*]*(Creative Commons (Legal Code\s+)?)?CC0 1\.0 Universal/im]],
  ['CC-BY-4.0', [/^[ \t#*]*(Creative Commons )?Attribution 4\.0 International/im]],
  ['Unlicense', [/This is free and unencumbered software released into the public domain/i]],
];
const LICENCE_MENTIONS: [string, RegExp[]][] = [
  ['MPL-2.0', [/Mozilla Public License,? (v\. ?|Version )2\.0/i]],
  ['AGPL-3.0', [/GNU AFFERO GENERAL PUBLIC LICENSE/i]],
  ['LGPL-2.1', [/GNU LESSER GENERAL PUBLIC LICENSE,?\s+Version 2\.1/i]],
  ['LGPL-2.0', [/GNU LIBRARY GENERAL PUBLIC LICENSE/i]],
  ['LGPL-3.0', [/GNU LESSER GENERAL PUBLIC LICENSE/i]],
  ['GPL-3.0', [/GNU GENERAL PUBLIC LICENSE/i, /version 3/i]],
  ['GPL-2.0', [/GNU GENERAL PUBLIC LICENSE/i, /version 2/i]],
  ['EPL-2.0', [/Eclipse Public License - v 2\.0/i]],
  ['CC0-1.0', [/CC0 1\.0 Universal/i]],
  ['CC-BY-4.0', [/Creative Commons Attribution 4\.0/i]],
];
const PROPRIETARY = /all rights reserved|proprietary|may not (be )?(cop(y|ied)|modif(y|ied)|distribut|reproduc)|no (license|licence) is granted|source[- ]available/i;
const RESTRICTED = /\bCommons Clause\b|\bBusiness Source License\b|\bElastic License\b|\bServer Side Public License\b|\bPolyForm\b|\bnon-?commercial (use|purposes) only\b|\bfor non-?commercial (use|purposes)\b|\bmay not be used (for|in) (any )?(commercial|production)\b|\bno (license|licence) is granted\b|\b(is|are) not (licensed )?under the (Apache|MIT|BSD)\b/i;
const SPDX_ATOM = /^(MIT|Apache-2\.0|BSD-[23]-Clause|ISC|0BSD|MPL-2\.0|GPL-[23]\.0(-only|-or-later)?|AGPL-3\.0(-only|-or-later)?|LGPL-[23]\.[01](-only|-or-later)?|CC0-1\.0|CC-BY-4\.0|Unlicense|BSL-1\.0|Zlib|EPL-2\.0|Python-2\.0)$/i;

type Expression = { id: string } | { op: 'AND' | 'OR'; parts: Expression[] };

function parseSpdx(text: string): Expression | null {
  const tokens = text.match(/[()]|[^\s()]+/g) ?? [];
  if (tokens.length > 200) return null;
  let at = 0;
  const is = (word: string) => tokens[at]?.toUpperCase() === word;
  const atom = (): Expression | null => {
    if (is('(')) {
      at++;
      const inner = level('OR');
      if (!inner || !is(')')) return null;
      at++;
      return inner;
    }
    const id = tokens[at++];
    if (!id || !SPDX_ATOM.test(id)) return null;
    if (is('WITH')) {
      at++;
      if (!/^[\w.-]+$/.test(tokens[at++] ?? '')) return null;
    }
    return { id };
  };
  const level = (op: 'OR' | 'AND'): Expression | null => {
    const next = () => (op === 'OR' ? level('AND') : atom());
    const parts = [next()];
    while (is(op)) {
      at++;
      parts.push(next());
    }
    return parts.some((p) => !p) ? null : parts.length === 1 ? parts[0] : { op, parts: parts as Expression[] };
  };
  const whole = level('OR');
  return at === tokens.length ? whole : null;
}

export const isSpdxExpression = (expr: string) => parseSpdx(expr) !== null;

export function spdxCompatible(expr: string, allowed: string[]): boolean {
  const names = new Set(allowed.map((a) => a.toLowerCase()));
  const ok = (e: Expression): boolean => ('id' in e ? names.has(e.id.toLowerCase()) : e.op === 'OR' ? e.parts.some(ok) : e.parts.every(ok));
  const parsed = parseSpdx(expr);
  return parsed ? ok(parsed) : names.has(expr.trim().toLowerCase());
}

export function detectLicence(text: string): string | null {
  if (RESTRICTED.test(text)) return 'LicenseRef-Proprietary';
  const texts = LICENCE_SIGNATURES.filter(([, signature]) => signature.every((r) => r.test(text))).map(([spdx, [first]]) => ({ spdx, at: text.search(first) }));
  if (texts.length) return texts.reduce((a, b) => (b.at < a.at ? b : a)).spdx;
  for (const [spdx, signature] of LICENCE_MENTIONS) if (signature.every((r) => r.test(text))) return spdx;
  return PROPRIETARY.test(text) ? 'LicenseRef-Proprietary' : null;
}

export const looksProprietary = (text: string) => PROPRIETARY.test(text) || RESTRICTED.test(text);
