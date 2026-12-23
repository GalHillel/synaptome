import os from 'node:os';

const SECRET = /(?<![A-Za-z0-9_-])(?:gh[a-z]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-(?=[\w-]*\d)[\w-]{32,}|[prs]k_(?:live|test)_[A-Za-z0-9]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[\w-]{35}|xox[a-z]-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{36}|glpat-[\w-]{20,}|hf_[A-Za-z0-9]{30,}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{20,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/([^\s:/@"'`]+):([^\s/@"'`]{6,})@/gi;
const EXAMPLE = /[${}<>*[\]]|^(?:your|my|some)|pass|pwd|secret|hidden|example/i;
export const HOME_PATH = /(?:[A-Za-z]:[\\/]+Users[\\/]+|\/Users\/|\/home\/)([A-Za-z0-9._-]+)/g;
export const PLACEHOLDER = /^(you|user|username|name|me|example|alice|bob|dev|node|runner|runneradmin|someone|demo|public|default|test|x|u|owner|root|fixture.*)$/i;

export function localIdentifiers(): string[] {
  const user = os.userInfo().username;
  return user.length >= 4 && !PLACEHOLDER.test(user) ? [user] : [];
}

export function hasSecret(text: string): boolean {
  return SECRET.test(text) || [...text.matchAll(ADDRESS)].some(([, user, password]) => !EXAMPLE.test(password) && password !== user);
}
