import os from 'node:os';

export const SECRET = /(ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-ant-[A-Za-z0-9-]{20,}|sk-[A-Za-z0-9]{32,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|xox[abp]-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{36})/;
export const HOME_PATH = /(?:[A-Za-z]:[\\/]+Users[\\/]+|\/Users\/|\/home\/)([A-Za-z0-9._-]+)/g;
export const PLACEHOLDER = /^(you|user|username|name|me|example|alice|bob|dev|node|runner|runneradmin|someone|demo|public|default|test|x|u|owner|root|fixture.*)$/i;

export function localIdentifiers(): string[] {
  const user = os.userInfo().username;
  return user.length >= 4 && !PLACEHOLDER.test(user) ? [user] : [];
}
