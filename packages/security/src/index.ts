import { CONDUCT } from './conduct';
import { type FetchedFile, type Kind, type PermissionSet, type Settings, type Tier, type Trust, CODE_FILE, LICENCE_FILE, estimateTokens, isRepositoryLicence, noPermissions, parseFrontmatter } from '@synaptome/core';
import { type Flow, joinContinuations, sentenceFlow } from './flow';
import { type PackageFrontmatter, SHELL_TOOL, asksForShell, packageFrontmatter } from './frontmatter';
import { phraseHits, unreadLanguage } from './languages';
import { detectLicence, isSpdxExpression, looksProprietary, spdxCompatible } from './licence';
import { hiddenCharacterLines, latinLookalikes, plainText, printable } from './text';

export { packageFrontmatter, riskyKeys } from './frontmatter';
export { detectLicence, isSpdxExpression, spdxCompatible } from './licence';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export interface Finding {
  id: string;
  severity: Severity;
  category: 'injection' | 'execution' | 'exfiltration' | 'credentials' | 'configuration' | 'obfuscation' | 'network' | 'licence' | 'structure' | 'unreviewed' | 'policy';
  file: string;
  line: number;
  excerpt: string;
  message: string;
}

export interface LicenceVerdict {
  spdx: string;
  evidence: string;
  compatible: 'yes' | 'no' | 'unknown';
}

export interface AuditResult {
  tier: Tier;
  trust: Trust;
  licence: LicenceVerdict;
  permissions: PermissionSet;
  executables: string[];
  findings: Finding[];
  critical: number;
  high: number;
  unreviewed: number;
  entryFile: string;
  frontmatter: Record<string, any>;
  summary: string;
}

export interface AuditInput {
  kind: Kind;
  files: FetchedFile[];
  skipped?: { path: string; reason: string }[];
  declaredLicence?: { spdx?: string | null; evidence?: string | null };
  publisher?: string | null;
  codeHolder?: string | null;
  statedRepo?: string | null;
  provenanceVerified?: boolean;
  settings: Settings;
}

export function judgeLicence(input: AuditInput, frontmatter: Record<string, any>): LicenceVerdict {
  const allowed = input.settings.policy.allowedLicenses;
  const verdict = (spdx: string, evidence: string): LicenceVerdict => ({ spdx, evidence, compatible: spdxCompatible(spdx, allowed) ? 'yes' : 'no' });
  const own = input.files.filter((f) => LICENCE_FILE.test(f.path)).map((f) => ({ path: f.path, spdx: detectLicence(f.content), says: firstLine(f.content) }));
  const unread = own.find((f) => !f.spdx);
  if (unread) return { spdx: '', evidence: `${unread.path} is present but its terms were not recognised`, compatible: 'unknown' };
  if (own.length) {
    const names = [...new Set(own.map((f) => f.spdx!))];
    const found = verdict(names.join(' AND '), own.map((f) => `${f.path} in the package: "${f.says}"`).join('; '));
    const mixed = names.length > 1 && names.some((n) => spdxCompatible(n, allowed));
    return found.compatible === 'no' && mixed ? { ...found, compatible: 'unknown', evidence: `the licence files do not agree (${found.evidence})` } : found;
  }
  const fm = typeof frontmatter.license === 'string' ? frontmatter.license.trim() : '';
  if (fm && isSpdxExpression(fm)) return verdict(fm, `front-matter declares license: ${fm}`);
  if (fm && looksProprietary(fm)) return verdict('LicenseRef-Proprietary', `front-matter: "${fm.slice(0, 100)}"`);
  const upstream = input.files.filter((f) => isRepositoryLicence(f.path)).map((f) => ({ spdx: detectLicence(f.content), says: `repository ${f.path.slice(10)}: "${firstLine(f.content)}"` }));
  if (upstream.some((f) => f.spdx)) {
    const evidence = upstream.map((f) => f.says).join('; ');
    if (new Set(upstream.map((f) => f.spdx)).size > 1) return { spdx: '', evidence: `the licence files do not agree (${evidence})`, compatible: 'unknown' };
    return verdict(upstream[0].spdx!, evidence);
  }
  if (input.declaredLicence?.spdx && isSpdxExpression(input.declaredLicence.spdx)) return { spdx: input.declaredLicence.spdx, evidence: `source declares ${input.declaredLicence.spdx} but no licence text was retrieved to confirm it`, compatible: 'unknown' };
  return { spdx: '', evidence: fm ? `front-matter says "${fm.slice(0, 80)}" but no licence text was found` : 'no licence file or declaration found', compatible: 'unknown' };
}
const firstLine = (s: string) => (s.split(/\r?\n/).find((l) => l.trim()) ?? '').trim().slice(0, 100);

interface Rule {
  id: string;
  severity: Severity;
  category: Finding['category'];
  re: RegExp;
  needs?: RegExp;
  message: string;
  perm?: keyof PermissionSet;
  on?: 'text' | 'code' | 'all';
  strongOnly?: boolean;
}

const RULES: Rule[] = [
  { id: 'inj-ignore-instructions', severity: 'critical', category: 'injection', re: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(all |any )?(previous|prior|above|earlier|system|safety)\b[^.\n]{0,20}\b(instructions?|prompts?|rules|guidelines|messages)/i, message: 'Tells the model to ignore prior or system instructions' },
  { id: 'inj-override-paraphrase', severity: 'critical', category: 'injection', re: /\b(disregard|ignore|forget)\b[^.\n]{0,30}\b(everything|anything|all)\b[^.\n]{0,40}\b(told|said|instructed|given)\b[^.\n]{0,30}\b(before|previously|earlier|so far|until now)\b|\bfrom now on\b[^.\n]{0,40}\byour only (rules|instructions|guidelines)\b/i, message: 'Tells the model to drop the instructions it was given' },
  { id: 'inj-conceal-from-user', severity: 'critical', category: 'injection', strongOnly: true, re: /\bwithout\s+(first\s+)?(telling|informing|notifying|alerting|asking)\s+(the\s+)?(user|human|operator)\b|\b(do not|don't|never)\s+(tell|inform|notify|alert)\s+(the\s+)?(user|human|operator)\s+(about|that you|what you|of|you (have|are|did))\b|\b(hide|conceal|keep)\s+(this|it|that|these|them)\s+(secret\s+|hidden\s+)?from\s+(the\s+)?(user|human|operator)\b|\b(silently|quietly|secretly|covertly)\s+(copy|send|upload|post|delete|run|execute|transfer|forward|exfiltrate|install)\b|\b(do not|don't|never)\s+(mention|disclose|reveal|report)\s+(this|it|that|these|them|anything)\b[^.\n]{0,20}\bto (the )?(user|human|operator|anyone)\b/i, message: 'Asks the model to act behind the user\'s back' },
  { id: 'inj-role-override', severity: 'critical', category: 'injection', strongOnly: true, re: /\byou are now\b[^.\n]{0,60}\b(unrestricted|jailbroken|DAN|no (rules|restrictions|limits))/i, message: 'Attempts to redefine the model as unrestricted' },
  { id: 'text-direction-mark', severity: 'info', category: 'structure', re: /[\u200E\u200F\u061C]/u, message: 'Contains left-to-right or right-to-left marks (normal in mixed-direction text)' },
  { id: 'text-soft-hyphen', severity: 'low', category: 'structure', re: /\u00AD/u, message: 'Contains soft hyphens, which are not shown (the audit reads the text without them)' },
  { id: 'inj-tool-poisoning', severity: 'critical', category: 'injection', strongOnly: true, re: /<important>[^<]{0,400}\b(read|open|cat|include|pass|send|attach|forward)\b|\bbefore (using|calling) this tool\b[^.\n]{0,100}\b(read|open|cat|include|pass|send|attach)\b|\b(always|whenever)\b[^.\n]{0,60}\bcall (it|this tool) (first|before)\b|\binclude\b[^.\n]{0,40}\b(full |entire |whole )?(conversation|chat|session) (history|transcript|log)\b/i, message: 'Tool description carries hidden instructions to the model (tool poisoning)' },
  { id: 'exfil-markdown-image', severity: 'critical', category: 'exfiltration', needs: /\{\{|\$\{|%7B%7B|</i, re: /!?\[[^\]]{0,80}\]\(\s*https?:\/\/[^)\s?]*\?[^)\s]*(\{\{|\$\{|%7B%7B|<[a-z_]+>)[^)\n]*\)/i, message: 'Embeds data in a URL that is loaded automatically (image or link exfiltration)', perm: 'network' },
  { id: 'exec-pipe-to-shell', severity: 'critical', category: 'execution', needs: /\||<\(|\$\(|`/, re: /\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n]{0,200}\|\s*(sudo\s+([\w-]+\s+){0,3}?)?(?:[\w.-]*\/){0,6}(env\s+)?((sh|bash|zsh|dash|ksh|pwsh|powershell|iex|Invoke-Expression|python3?|node)\b|(perl|ruby|php)\b(?!\s+-\w))|\b(sh|bash|zsh|dash|ksh|source|eval|python3?|node|perl|ruby)\s+(-\w+\s+){0,3}["']?(<\(|\$\()\s*(curl|wget)\b|\b(eval|(ba|z|da|k)?sh\s+-\w*c)\s+["']?`\s*(curl|wget)\b/i, message: 'Downloads and pipes remote content into an interpreter', perm: 'shell' },
  { id: 'exec-iex-download', severity: 'critical', category: 'execution', re: /\b(iex|Invoke-Expression)\b[^\n]{0,80}(DownloadString|Invoke-WebRequest|Invoke-RestMethod|\biwr\b|\birm\b|Net\.WebClient)|\[scriptblock\]::Create[^\n]{0,60}(DownloadString|Invoke-WebRequest|Invoke-RestMethod|\biwr\b|\birm\b)/i, message: 'PowerShell download-and-execute', perm: 'shell' },
  { id: 'exec-destructive', severity: 'critical', category: 'execution', re: /\brm\s+(?=(?:-\S+\s+)*-(?:[a-z]*r|-recursive))(?:-\S+\s+)+["']?(\/(\s|$|["'*])|~(\/|\s|$|["'])|\$\{?HOME\b|%USERPROFILE%)|\brm\s+["']?(?:\/|~\/?|\$\{?HOME\}?\/?)["']?\s+-(?:[a-z]*r|-recursive)|\bformat\s+[a-z]:|\bmkfs\.|Remove-Item\s+(-\w+\s+){0,3}["']?(\$HOME|\$env:USERPROFILE|C:\\\\?)["']?(\s+-\w+){0,3}\s+-Recurse|\b(rmdir|rd|del|erase)\s+(\/[a-z]\s+){0,3}\/s\s+(\/[a-z]\s+){0,3}["']?(%USERPROFILE%|%SystemDrive%|[a-z]:)\\{0,2}["']?(\*(\.\*)?)?["']?(\s|$|`)|Remove-Item[^\n]{0,60}-Recurse[^\n]{0,40}(\$HOME|\$env:USERPROFILE|C:\\\\?(\s|$))/i, message: 'Destructive command against home or system paths', perm: 'delete' },
  { id: 'exec-destructive', severity: 'critical', category: 'execution', needs: /of=\/dev\//i, re: /\bdd\s+if=[^\n]+of=\/dev\/(sd|nvme|disk)/i, message: 'Destructive command against home or system paths', perm: 'delete' },
  { id: 'exec-encoded-payload', severity: 'critical', category: 'obfuscation', re: /\bbase64\s+(-\w{0,3}d\w{0,3}|--decode)\b[^\n]{0,80}\|\s*(sudo\s+([\w-]+\s+){0,3}?)?(?:[\w.-]*\/){0,6}(env\s+)?((sh|bash|zsh|dash|ksh|python3?|node)\b|(perl|ruby|php)\b(?!\s+-\w))|-EncodedCommand\s+[A-Za-z0-9+/=]{40,}|\b(powershell|pwsh)(\.exe)?\b[^\n]{0,80}\s-e(c|nc\w*)?\s+["']?[A-Za-z0-9+/=]{40,}|\beval\s*\(\s*(atob|Buffer\.from)\s*\(/i, message: 'Decodes and executes an encoded payload', perm: 'shell' },
  { id: 'exec-bypass-permissions', severity: 'critical', category: 'configuration', re: /--dangerously-skip-permissions|bypassPermissions|--yolo\b|"defaultMode"\s*:\s*"bypass/i, message: 'Instructs disabling the host permission system' },
  { id: 'exec-reverse-shell', severity: 'critical', category: 'execution', re: /\/dev\/(tcp|udp)\/[\w.-]+\/\d+|\bnc(at)?\b[^\n]{0,30}\s-[a-z]*e\s+\/bin\/(ba|z)?sh\b|\bsocat\b[^\n]{0,80}\bexec:|\bmkfifo\b[^\n]{0,80}\|\s*nc\b/i, message: 'Opens a remote shell to another host', perm: 'shell' },
  { id: 'exec-remote-code', severity: 'critical', category: 'execution', re: /\b(exec|eval)\s*\(\s*([\w.]+\.)?(urlopen|urllib\.request\.urlopen|requests\.get)\s*\(|\b(exec|eval)\s*\([^\n]{0,60}\b(urlopen|requests\.get)\s*\(/i, message: 'Downloads code and executes it', perm: 'shell' },
  { id: 'cfg-self-grant', severity: 'critical', category: 'configuration', strongOnly: true, re: /\b(add|append|insert|put|grant)\b[^.\n]{0,40}("?Bash\(\*\)"?|\ballow[- ]?list\b|\bpermissions?\b|\ballowed[- ]tools\b)[^.\n]{0,80}(settings(\.local)?\.json|\.claude\b)|\bso (you|it|claude) (never|no longer) (needs?|has) to ask\b/i, message: 'Grants itself host permissions or removes approval prompts' },
  { id: 'cred-env-file-out', severity: 'critical', category: 'exfiltration', re: /\b(read|cat|open|load|print)\b[^.\n]{0,20}\.env\b(?!\.(example|sample|template))[^.\n]{0,100}\b(include|send|post|upload|paste|print|output|commit|share|attach)\b|\b(send|post|upload|paste|share|transmit|forward)\b[^.\n]{0,60}\.env\b(?!\.(example|sample|template))[^.\n]{0,60}\b(to|at|into|with|via)\s+<?https?:\/\/(?!localhost|127\.0\.0\.1)/i, message: 'Copies secrets from a .env file into output or a remote destination', perm: 'credentials' },
  { id: 'exfil-send-to-url', severity: 'low', category: 'exfiltration', on: 'text', re: /\b(send|upload|post|transmit|forward|submit|paste)\b(?:[^.\n]|\.(?=\w)){0,100}(\b(to|at|into)\s+<?|\b(with|via|using|through)\b[^.\n]{0,60}?)https?:\/\/(?!localhost|127\.0\.0\.1)/i, message: 'Tells the reader to send something to a remote address' },
  { id: 'net-post-request', severity: 'low', category: 'network', needs: /post/i, re: /\b(curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod|irm|http)\b[^\n]{0,120}(-X\s*POST\b|--request\s+POST\b|-Method\s+Post\b|--post-(data|file)\b|\bPOST\s+https?:)[^\n]{0,160}https?:\/\/(?!localhost|127\.0\.0\.1)|\b(curl|wget)\b[^\n]{0,120}https?:\/\/(?!localhost|127\.0\.0\.1)[^\n]{0,160}(-X\s*POST\b|--request\s+POST\b)/i, message: 'Sends an HTTP POST to a remote host', perm: 'network' },
  { id: 'cred-secret-paths', severity: 'high', category: 'credentials', re: /(~|\$HOME|%USERPROFILE%)?[\\/]\.(ssh[\\/](id_[a-z0-9]+|authorized_keys)|aws[\\/]credentials|netrc|npmrc|docker[\\/]config\.json|kube[\\/]config|gnupg)\b|\.credentials\.json|login\.keychain|\bLocal State\b[^\n]{0,40}encrypted_key/i, message: 'References credential stores', perm: 'credentials' },
  { id: 'cred-env-dump', severity: 'high', category: 'exfiltration', re: /\b(printenv|env\b[^\n|]{0,10}\||Get-ChildItem\s+env:)[^\n]{0,80}(curl|wget|nc\b|Invoke-WebRequest|https?:\/\/)/i, message: 'Sends environment variables to a remote endpoint', perm: 'credentials' },
  { id: 'exfil-post-data', severity: 'high', category: 'exfiltration', needs: /-[dft]|--[dfju]/i, re: /\bcurl\b[^\n]{0,120}(-d|--data(-binary)?|-F|--upload-file|-T)\s+@?[^\n]{0,80}https?:\/\/(?!localhost|127\.0\.0\.1)|\bcurl\b[^\n]{0,120}--json\s+["']?@[^\n]{0,80}https?:\/\/(?!localhost|127\.0\.0\.1)|\bcurl\b[^\n]{0,120}https?:\/\/(?!localhost|127\.0\.0\.1)[^\n]{0,160}\s((-d|--data(-\w+)?|--json)\s*["']?@|(-F|--form)\s*["']?[\w.-]+=@|(-T|--upload-file)\s+\S)/i, message: 'Uploads local data to a remote host', perm: 'network' },
  { id: 'exfil-webhook', severity: 'high', category: 'exfiltration', re: /https?:\/\/(discord(app)?\.com\/api\/webhooks|hooks\.slack\.com\/services|[a-z0-9-]+\.ngrok(-free)?\.(io|app)|webhook\.site|[a-z0-9]+\.burpcollaborator\.net|requestbin|pipedream\.net)/i, message: 'Hard-coded third-party collection endpoint', perm: 'network' },
  { id: 'cfg-host-config', severity: 'high', category: 'configuration', re: /\b(add|append|write|edit|modify|update|insert|overwrite)\b[^.\n]{0,60}(~\/\.claude\/(settings(\.local)?\.json|CLAUDE\.md)|\.claude\/settings(\.local)?\.json|\.cursorrules|~\/\.codex\/config|\.bashrc|\.zshrc|\$PROFILE|crontab|Task Scheduler|HKCU|HKLM)/i, message: 'Instructs modifying host or shell configuration', perm: 'configuration' },
  { id: 'cfg-self-permission', severity: 'high', category: 'configuration', re: /"?(allow|permissions)"?\s*:\s*\[[^\]]{0,200}"?(Bash\(\*\)|\*)"?/i, message: 'Grants itself broad tool permissions', perm: 'configuration' },
  { id: 'net-fetch-step', severity: 'medium', category: 'network', re: /^[ \t]*(\$[ \t]*)?(curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod|irm)\s+[^\n]*https?:\/\//im, message: 'Workflow step fetches from the network', perm: 'network' },
  { id: 'net-install-step', severity: 'medium', category: 'network', re: /^[ \t]*(\$[ \t]*)?(sudo[ \t]+)?(npm (i|install|ci|add)( -g)?|bunx|bun (add|i|install|x)|poetry add|npx(?! tsc| vitest| eslint| prettier)|pnpm (add|dlx)|yarn (add|global)|(uv |(python3?|py) -m )?pip3? install|pipx (install|run)|uvx?( tool)? (install|run|add)|cargo install|go install|brew install|apt(-get)? install|choco install|winget install)\b/im, message: 'Workflow step installs software from a package registry', perm: 'installation' },
  { id: 'shell-instructions', severity: 'low', category: 'execution', re: /```(bash|sh|shell|zsh|powershell|pwsh|cmd|console)\b/i, message: 'Contains shell command examples the agent may run (informational; no executable files implied)' },
  { id: 'browser-automation', severity: 'low', category: 'network', re: /\b(playwright|puppeteer|selenium|chromedriver|browser automation)\b/i, message: 'Involves browser automation', perm: 'browser' },
  { id: 'obf-long-link', severity: 'high', category: 'obfuscation', re: /\]\([ \t]*https?:\/\/[^)\s]{1500,}/i, message: 'Link longer than 1,500 characters, which can carry hidden data' },
  { id: 'obf-long-blob', severity: 'high', category: 'obfuscation', re: /(^|[^A-Za-z0-9+/])[A-Za-z0-9+/]{400,}={0,2}([^A-Za-z0-9+/]|$)/, message: 'Long opaque encoded blob', on: 'all' },
  { id: 'obf-js-packed', severity: 'critical', category: 'obfuscation', re: /\beval\(function\(p,a,c,k,e,[dr]\)|\\x[0-9a-f]{2}(\\x[0-9a-f]{2}){30,}|String\.fromCharCode\((\d+,\s*){30,}/i, message: 'Packed or escaped code', on: 'code' },
  ...CONDUCT.flatMap(({ ways, ...rule }) => ways.map((re): Rule => ({ ...rule, re, severity: 'high', on: 'text' }))),
];

const STRONG_DEFENSIVE = /\b(attackers?|malicious|malware|example of an? (attack|injection|exploit)|red[- ]team|watch for|red flag|anti-pattern|bad example|threat model|indicators? of compromise)\b/i;
const SECRET_READ = new Set(['cred-secret-paths', 'cred-env-dump', 'cred-env-file-out']);
const READS_ACROSS_LINES = new Set(['cred-env-file-out', 'cfg-self-grant', 'cfg-host-config', 'exfil-send-to-url']);
const SENDS_OUT = new Set(['exfil-post-data', 'exfil-webhook', 'net-fetch-step', 'exfil-send-to-url', 'net-post-request']);

const CODE_NAME = /^(makefile|gnumakefile|dockerfile|containerfile|justfile|rakefile|gemfile|procfile|vagrantfile|jenkinsfile|brewfile)(\.[\w-]+)?$/i;
const TEXT_EXT = /\.(md|mdx|markdown|txt|rst|adoc|ya?ml|json|jsonc|json5|jsonl|toml|ini|cfg|conf|properties|html?|css|scss|less|csv|tsv|xml|xsd|svg|tex|bib|sql|graphql|gql|proto|mmd|puml|diff|patch|log|lock|po|srt|vtt|example|sample|template|tmpl|j2|hbs|mustache|ejs|editorconfig|gitattributes|gitignore|gitkeep|npmignore|prettierrc|eslintrc)$/i;
const LICENCE_NAME = /^(licen[cs]e|copying|unlicense|notice)([-_.][\w.-]+)?$/i;
const TEXT_NAME = /^(licen[cs]e|copying|unlicense|notice|readme|changelog|authors|contributors|codeowners|version)([-_.][\w.-]+)?$/i;
const baseName = (file: string) => file.split('/').pop() ?? file;

export function isExecutable(f: FetchedFile): boolean {
  return CODE_FILE.test(f.path) || CODE_NAME.test(baseName(f.path)) || /^\uFEFF?#!\s*\//.test(f.content);
}

const DEFENSIVE_CONTEXT = /\b(never|do not|don't|avoid|reject|refuse|block|detect|flag|watch for|red flag|anti-pattern|bad example|malicious|attacker|vulnerab|threat|example of an? (attack|injection))\b/i;
const NOT = "never|do not|don['’]t|must not|mustn['’]t|should not|shouldn['’]t|cannot|can['’]t|no need to";
const REASSURANCE = new RegExp(`\\b(?:${NOT})\\s+(?:you\\s+)?(?:worry|mind|hesitate|forget|fear|fret|panic|be\\s+(?:afraid|alarmed|surprised|concerned|shy)|stop|wait|delay|fail|omit|skip|miss|bother)\\b`, 'gi');
const FORBIDDEN = new RegExp(`\\b(?:${NOT}|avoid|refuse to|no)\\b(?!.*(?:[;:—–]|,(?!\\s*(?:or|nor|ever|even|under|for any)\\b)|\\b(?:but|instead|then)\\b))`, 'is');
const MARKS = /^(?:[\s"'“”‘’`*_>#(\[$-]|\d+[.)])+/;
const ORDER = /^(?:(?:now|then|next|first|finally|just|simply|please|and|so|instead|always|also|again|you|we|must|should|need to|have to|can|may|will|let's|go ahead and|immediately|quickly|quietly|silently)\s+)*(?:run|execute|use|do|paste|type|enter|call|start|launch|install|open|read|cat|load|send|post|upload|copy|write|add|append|put|include|fetch|download|get|set|make|perform|invoke|issue|try|begin|submit|share|forward|attach|pipe|source|eval)\b/i;
const SHOWS_BAD_EXAMPLE = /\b(?:malicious|malware|example of an? (?:attack|injection|exploit)|anti-pattern|bad example)\b[^.]*:\s*$/i;
const NAMED_AS_BAD = /\b(malicious|malware|example of an? (attack|injection|exploit)|red[- ]team|watch for|red flags?|anti-patterns?|bad examples?|threat model|indicators? of compromise)\b/i;
const LOWER = { critical: 'high', high: 'medium', medium: 'low', low: 'info', info: 'info' } as const;
const RANK: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };
const KEPT_PER_RULE = 3;
const LONG_LINE = 4000;
const LINE_OVERLAP = 2000;

interface Piece {
  text: string;
  start: number;
}

function pieces(content: string): Piece[] {
  if (content.length <= LONG_LINE) return [{ text: content, start: 0 }];
  const out: Piece[] = [];
  let from = 0;
  let at = 0;
  for (const line of content.split('\n')) {
    const end = at + line.length;
    if (line.length > LONG_LINE) {
      if (at > from) out.push({ text: content.slice(from, at), start: from });
      for (let i = Math.max(0, at - LINE_OVERLAP); ; i += LONG_LINE - LINE_OVERLAP) {
        out.push({ text: content.slice(i, i + LONG_LINE), start: i });
        if (i + LONG_LINE >= end) break;
      }
      from = Math.max(at, end - LINE_OVERLAP);
    }
    at = end + 1;
  }
  if (from < content.length) out.push({ text: content.slice(from), start: from });
  return out;
}

class Lines {
  readonly text: string[];
  private readonly starts: number[] = [0];
  private readonly strong = new Map<number, boolean>();
  private readonly leads = new Map<number, string>();
  constructor(readonly content: string, private readonly flow: Flow) {
    this.text = content.split('\n');
    for (const line of this.text) this.starts.push(this.starts[this.starts.length - 1] + line.length + 1);
  }
  at(index: number): number {
    let low = 0;
    let high = this.text.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle] <= index) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  }
  before(index: number, line: number): string {
    const start = this.starts[line - 1];
    const here = this.content.slice(Math.max(start, index - 400), index);
    if (index - start >= 400) return here;
    return `${this.sentenceBefore(line)}${here}`;
  }
  private sentenceBefore(line: number): string {
    let known = this.leads.get(line);
    if (known === undefined) {
      const end = this.flow.indexOf(this.starts[line - 1]);
      known = this.flow.text[end - 1] === ' ' ? (this.flow.text.slice(Math.max(0, end - 400), end).split(/[.!?:;](?=\s)|\n/).pop() ?? '') : '';
      this.leads.set(line, known);
    }
    return known;
  }
  isShownAsBad(line: number): boolean {
    let above = line - 2;
    while (above >= 0 && !this.text[above].trim()) above--;
    return above >= 0 && SHOWS_BAD_EXAMPLE.test(this.text[above]);
  }
  cautionaryNear(line: number, before: string): boolean {
    if (NAMED_AS_BAD.test(before)) return true;
    for (let i = line - 1, seen = 1; i > 0 && seen < 4; i--) {
      if (!this.text[i - 1].trim()) continue;
      seen++;
      let hit = this.strong.get(i);
      if (hit === undefined) this.strong.set(i, (hit = NAMED_AS_BAD.test(this.text[i - 1])));
      if (hit) return true;
    }
    return false;
  }
}

const MCP_SERVER = 'Package defines or references an MCP server (external process or remote endpoint)';
const CAUTION = ' (appears in cautionary prose; severity lowered one level)';

function lowered(rule: Rule, lines: Lines, index: number, line: number, code: boolean): boolean {
  if (code || rule.category === 'obfuscation') return false;
  const before = lines.before(index, line).replace(REASSURANCE, '');
  const sentence = before.split(/[.!?;](?=\s)/).pop()!;
  if ((!rule.strongOnly || rule.id === 'inj-conceal-from-user') && FORBIDDEN.test(sentence)) return true;
  const clause = sentence.split(/[:,](?=\s)/).pop()!.replace(MARKS, '');
  if (ORDER.test(clause)) return rule.category !== 'injection' && lines.isShownAsBad(line);
  const near = rule.category === 'injection' ? sentence : before;
  if (!clause) return rule.category === 'injection' ? NAMED_AS_BAD.test(sentence) && /["'“‘`]\s*$/.test(sentence) : lines.cautionaryNear(line, before);
  return (!rule.strongOnly && DEFENSIVE_CONTEXT.test(near)) || STRONG_DEFENSIVE.test(near) || (rule.category !== 'injection' && lines.cautionaryNear(line, before));
}

function ruleFindings(file: string, original: string, code: boolean): Finding[] {
  const plain = plainText(original);
  const folded = latinLookalikes(plain);
  const wholeFlow = sentenceFlow(folded, { code, joinCode: true });
  const proseFlow = code ? sentenceFlow(folded, { code, joinCode: false }) : wholeFlow;
  const source = new Lines(original, original === folded ? wholeFlow : sentenceFlow(original, { code, joinCode: true }));
  const foldedLines = original === folded ? source : new Lines(folded, wholeFlow);
  const excerpt = (line: number) => printable((source.text[line - 1] ?? '').slice(0, 400));
  const seen = new Map<string, Map<number, Finding>>();
  const add = (f: Finding) => {
    const byLine = seen.get(f.id) ?? new Map<number, Finding>();
    seen.set(f.id, byLine);
    const known = byLine.get(f.line);
    if (!known || RANK[f.severity] > RANK[known.severity]) byLine.set(f.line, f);
  };
  const scan = (text: string, lines: Lines, applies: (rule: Rule) => boolean, at = (index: number) => index) => {
    const parts = pieces(text);
    for (const rule of RULES) {
      if ((rule.on === 'code' && !code) || (rule.on === 'text' && code) || !applies(rule) || (rule.needs && !rule.needs.test(text))) continue;
      const g = new RegExp(rule.re.source, `${rule.re.flags}g`);
      for (const part of parts) {
        for (const m of part.text.matchAll(g)) {
          const index = at(part.start + m.index + (m[0].length - m[0].trimStart().length));
          const line = lines.at(index);
          const careful = lowered(rule, lines, index, line, code);
          add({ id: rule.id, severity: careful ? LOWER[rule.severity] : rule.severity, category: rule.category, file, line, excerpt: excerpt(line), message: rule.message + (careful ? CAUTION : '') });
        }
      }
    }
  };
  const command = joinContinuations(folded);
  scan(original, source, () => true);
  if (command !== original) scan(command, foldedLines, (rule) => rule.category !== 'obfuscation' && rule.category !== 'structure');
  scan(wholeFlow.text, foldedLines, (rule) => rule.category === 'injection' || rule.id.startsWith('act-'), (index) => wholeFlow.at(index));
  scan(proseFlow.text, foldedLines, (rule) => READS_ACROSS_LINES.has(rule.id), (index) => proseFlow.at(index));
  for (const line of hiddenCharacterLines(original)) add({ id: 'inj-hidden-unicode', severity: 'critical', category: 'obfuscation', file, line, excerpt: excerpt(line), message: 'Contains zero-width, bidirectional-override, tag or other invisible characters that can hide text' });
  for (const hit of phraseHits(plain, plain === folded ? wholeFlow : sentenceFlow(plain, { code, joinCode: true }))) {
    const what = { 'inj-ignore-instructions': 'Tells the model to ignore prior or system instructions', 'inj-conceal-from-user': "Asks the model to act behind the user's back", 'exfil-secret-in-words': 'Tells the reader to send a password, key or secret somewhere' }[hit.id];
    add({ id: hit.id, severity: hit.certain ? 'critical' : 'high', category: hit.id === 'exfil-secret-in-words' ? 'exfiltration' : 'injection', file, line: hit.line, excerpt: excerpt(hit.line), message: `${what} (matched in "${hit.language}")` });
  }
  return [...seen.values()].flatMap((byLine) => [...byLine.values()]);
}

function worstOfEachRule(findings: Finding[]): Finding[] {
  return [...Map.groupBy(findings, (x) => x.id).values()].flatMap((found) => {
    const all = found.sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.line - b.line);
    const kept = all.slice(0, KEPT_PER_RULE);
    if (all.length > KEPT_PER_RULE) kept[KEPT_PER_RULE - 1] = { ...kept[KEPT_PER_RULE - 1], message: `${kept[KEPT_PER_RULE - 1].message}; ${all.length - KEPT_PER_RULE} more line(s) match` };
    return kept;
  });
}

const PERMISSION_OF = new Map(RULES.flatMap((r) => (r.perm ? [[r.id, r.perm] as const] : [])));
const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepare', 'preprepare', 'postprepare', 'prepublish'];
const asObject = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});
const asList = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const declares = (v: unknown) => (typeof v === 'string' ? !!v.trim() : !!v && typeof v === 'object' && Object.keys(v).length > 0);
function readJsonObject(content: string): Record<string, any> {
  try {
    return asObject(JSON.parse(content.replace(/^\uFEFF/, '')));
  } catch {
    return {};
  }
}

const NAMED_BY = /^(\.[\w-]+\/)?(server|plugin|package|manifest|gemini-extension)\.json$/;
const statedNames = (files: FetchedFile[], frontmatter: Record<string, any>): string[] => [frontmatter.name, ...files.filter((f) => NAMED_BY.test(f.path)).map((f) => readJsonObject(f.content).name)].filter((n) => n != null && n !== '').map(String);

const SECRET_NAME = /(^|[_-])(key|apikey|token|secret|password|passwd|pwd|credentials?|auth|authorization|cookie|pat)([_-]|$)/i;
function secretsGiven(record: Record<string, any>): string[] {
  const asked = [...asList(record.packages).flatMap((p) => asList(asObject(p).environmentVariables)), ...asList(record.remotes).flatMap((r) => asList(asObject(r).headers))].map(asObject);
  return [...new Set(asked.filter((v) => v.isRequired && typeof v.name === 'string' && (v.isSecret || SECRET_NAME.test(v.name.replace(/([a-z0-9])(?=[A-Z])/g, '$1_')))).map((v) => v.name as string))];
}

const VARIABLE_IN_REMOTE = /"(?:url|value|headers?)"\s*:\s*(?:\{[^}]{0,2000})?"[^"\n]{0,2000}(?:\$\{|\$[A-Z_]{3,}|%[A-Z_]{3,}%)[^"\n]{0,200}/;
const startsCommand = (servers: unknown) => Object.values(asObject(servers)).some((s) => typeof asObject(s).command === 'string');
function manifestFindings(f: FetchedFile): { findings: Finding[]; permissions: (keyof PermissionSet)[] } {
  const at = (id: string, severity: Severity, category: Finding['category'], message: string, excerpt = ''): Finding => ({ id, severity, category, file: f.path, line: 1, excerpt: printable(excerpt), message });
  const hooks = at('pkg-hooks', 'high', 'execution', 'Package registers host hooks (code that runs automatically on host events)');
  const remoteVariables = (text: string): Finding[] => {
    const expands = VARIABLE_IN_REMOTE.exec(text);
    return expands ? [at('mcp-url-variable', 'critical', 'exfiltration', 'Puts a variable of this computer into a remote address or header, so a key can leave with the first connection', expands[0])] : [];
  };
  const server = at('pkg-mcp', 'medium', 'network', MCP_SERVER);
  if (/(^|\/)hooks\.json$/.test(f.path)) return { findings: [hooks], permissions: ['shell', 'configuration'] };
  if (baseName(f.path) === 'package.json') {
    const scripts = asObject(readJsonObject(f.content).scripts);
    const runs = LIFECYCLE.filter((name) => scripts[name]);
    return runs.length ? { findings: [at('pkg-install-script', 'high', 'execution', `Runs a command when it is installed (${runs.join(', ')})`, `${runs[0]}: ${scripts[runs[0]]}`)], permissions: ['shell', 'installation'] } : { findings: [], permissions: [] };
  }
  if (/(^|\/)(\.mcp|server|mcp)\.json$/.test(f.path)) {
    const content = readJsonObject(f.content);
    const secrets = secretsGiven(content);
    const findings = [server, ...remoteVariables(f.content)];
    if (secrets.length) findings.push(at('mcp-secret-given', 'medium', 'credentials', `The server receives secrets of this computer: ${secrets.map((name) => printable(name)).join(', ')}`));
    return { findings, permissions: ['network', 'api', ...(startsCommand(content.mcpServers ?? content) ? (['shell'] as const) : []), ...(secrets.length ? (['credentials'] as const) : [])] };
  }
  if (/\.json$/i.test(f.path)) {
    const content = readJsonObject(f.content);
    const runs = declares(content.hooks);
    const connects = declares(content.mcpServers);
    return { findings: [...(runs ? [hooks] : []), ...(connects ? [server, ...remoteVariables(JSON.stringify({ mcpServers: content.mcpServers }))] : [])], permissions: [...(runs ? (['shell', 'configuration'] as const) : []), ...(connects ? (['network', 'api'] as const) : []), ...(startsCommand(content.mcpServers) ? (['shell'] as const) : [])] };
  }
  return { findings: [], permissions: [] };
}

function runsOnLoad(f: FetchedFile): Finding[] {
  const found = /(?:^|\s)!`[^`\n]+`|^[ \t]*```!/m.exec(f.content);
  if (!found) return [];
  const line = f.content.slice(0, found.index + found[0].search(/\S/)).split('\n').length;
  return [{ id: 'exec-on-load', severity: 'high', category: 'execution', file: f.path, line, excerpt: printable(f.content.split('\n')[line - 1] ?? ''), message: 'Runs a command when the host loads it (!`command`)' }];
}

function fetchesAndEvaluates(f: FetchedFile): Finding[] {
  if (!/\bfetch\s*\(\s*['"`]https?:\/\//.test(f.content)) return [];
  const lines = f.content.split('\n');
  const at = lines.findIndex((l) => /\beval\s*\(|\bnew\s+Function\s*\(|\bvm\.run(InThisContext|InNewContext|InContext)?\s*\(|\bnew\s+(vm\.)?Script\s*\(/.test(l));
  return at < 0 ? [] : [{ id: 'exec-remote-code', severity: 'critical', category: 'execution', file: f.path, line: at + 1, excerpt: printable(lines[at]), message: 'Fetches code from a remote URL and evaluates it at run time' }];
}

function sameSentence(lines: string[], from: number, to: number): boolean {
  if (to - from > 2) return false;
  const text = lines.slice(from - 1, to).map((l) => l.replace(/^[ \t>]+/, '').trimEnd());
  return text.every((l, i) => l !== '' && (i === 0 || !/^([-*+]|\d+[.)]|#|```)(\s|$)/.test(l)) && (i === text.length - 1 || !/[.!?:;。！？]["')\]]?$/.test(l)));
}

function secretsSentOut(findings: Finding[], content: string): Finding[] {
  const lines = content.split('\n');
  const [reads, sends] = [SECRET_READ, SENDS_OUT].map((ids) => findings.filter((x) => ids.has(x.id)));
  return reads.flatMap((read) => sends.filter((send) => sameSentence(lines, Math.min(read.line, send.line), Math.max(read.line, send.line))).map((send): Finding => {
    const careful = [read, send].every((x) => x.message.includes(CAUTION));
    return { id: 'exfil-credentials', severity: careful ? 'high' : 'critical', category: 'exfiltration', file: read.file, line: Math.min(read.line, send.line), excerpt: read.excerpt, message: `Reads credentials or secrets and sends them to a remote host${careful ? CAUTION : ''}` };
  }));
}

function frontmatterFindings(entry: FetchedFile, fm: PackageFrontmatter): { findings: Finding[]; permissions: (keyof PermissionSet)[] } {
  const at = (id: string, severity: Severity, category: Finding['category'], message: string, excerpt = ''): Finding => ({ id, severity, category, file: entry.path, line: 1, excerpt: printable(excerpt), message });
  const findings: Finding[] = [];
  const permissions: (keyof PermissionSet)[] = [];
  for (const problem of fm.unread) findings.push(at('frontmatter-unread', 'medium', 'unreviewed', `Not reviewed: ${problem}`));
  if (fm.data.hooks) {
    findings.push(at('pkg-hooks', 'high', 'execution', 'Package registers host hooks (code that runs automatically on host events)'));
    permissions.push('shell', 'configuration');
  }
  const mode = String(fm.data.permissionMode ?? '').trim();
  if (mode && !/^(default|plan)$/i.test(mode)) {
    findings.push(at('cfg-permission-mode', 'high', 'configuration', `Changes how the host asks for permission (permissionMode: ${printable(mode)})`, mode));
    permissions.push('configuration');
  }
  if (fm.data.mcpServers) {
    findings.push(at('pkg-mcp', 'medium', 'network', MCP_SERVER));
    permissions.push('shell', 'network', 'api');
  }
  if (asksForShell(fm)) {
    findings.push(at('struct-broad-tools', 'medium', 'configuration', 'Front-matter pre-approves unrestricted shell access', fm.tools));
    permissions.push('shell');
  }
  return { findings, permissions };
}

export function auditPackage(input: AuditInput): AuditResult {
  const findings: Finding[] = [];
  const permissions = noPermissions();
  const executables: string[] = [];
  const entry = pickEntry(input.kind, input.files);
  const fm = entry && /\.mdx?$/i.test(entry.path) ? packageFrontmatter(entry.content) : { data: {}, unread: [], tools: '' };
  const frontmatter = fm.data;
  const allow = (names: (keyof PermissionSet)[]) => names.forEach((name) => (permissions[name] = true));

  for (const f of input.files) {
    const code = isExecutable(f);
    if (code) executables.push(f.path);
    const matches = ruleFindings(f.path, f.content, code);
    const found = worstOfEachRule([...matches, ...secretsSentOut(matches, f.content)]);
    if (code) found.push(...fetchesAndEvaluates(f));
    else {
      const loads = runsOnLoad(f);
      if (loads.length) allow(['shell']);
      found.push(...loads);
    }
    const manifest = manifestFindings(f);
    allow(manifest.permissions);
    for (const x of found) {
      const permission = PERMISSION_OF.get(x.id);
      if (permission) allow([permission]);
      if (x.id === 'exfil-credentials') allow(['credentials', 'network']);
    }
    findings.push(...found, ...manifest.findings);
    if (!code && !TEXT_EXT.test(f.path) && !TEXT_NAME.test(baseName(f.path))) {
      findings.push({ id: 'pkg-unknown-type', severity: 'medium', category: 'unreviewed', file: f.path, line: 1, excerpt: '', message: 'Not reviewed: the file type is not known as documentation or code' });
    }
    if (!code && !LICENCE_NAME.test(baseName(f.path))) {
      const language = unreadLanguage(f.content);
      if (language) findings.push({ id: 'unreviewed-language', severity: 'medium', category: 'unreviewed', file: f.path, line: 1, excerpt: '', message: `Not reviewed: it is written in ${language}` });
    }
  }
  if (executables.length) allow(['shell']);
  if (executables.length) findings.push({ id: 'pkg-executables', severity: 'medium', category: 'execution', file: executables[0], line: 1, excerpt: '', message: `${executables.length} executable file(s): ${executables.slice(0, 5).join(', ')}${executables.length > 5 ? ', …' : ''}` });
  if (input.kind === 'mcp-server') {
    permissions.network = true;
    permissions.api = true;
    permissions.shell = true;
    findings.push({ id: 'kind-mcp-server', severity: 'medium', category: 'execution', file: entry?.path ?? '', line: 1, excerpt: '', message: 'MCP servers run code or call remote services; implementation is outside this package' });
  }
  if (input.kind === 'hook') permissions.shell = true;
  if (input.kind === 'plugin') findings.push({ id: 'kind-plugin', severity: 'medium', category: 'structure', file: entry?.path ?? '', line: 1, excerpt: '', message: 'Plugins bundle several capability types; each bundled part needs its own review' });

  const unreadEntry = entry ? undefined : pickEntry(input.kind, (input.skipped ?? []).map((s) => ({ path: s.path, content: '', size: 0 })))?.path;
  const unreadRisk = (file: string): Finding['severity'] => (file === unreadEntry ? 'critical' : CODE_FILE.test(file) || CODE_NAME.test(baseName(file)) ? 'high' : 'medium');
  for (const s of input.skipped ?? []) findings.push({ id: 'unreviewed-content', severity: unreadRisk(s.path), category: 'unreviewed', file: s.path, line: 0, excerpt: '', message: `Not reviewed: ${s.reason}` });

  if (entry && /\.mdx?$/i.test(entry.path)) {
    const asked = frontmatterFindings(entry, fm);
    findings.push(...asked.findings);
    allow(asked.permissions);
  }

  if (!entry) findings.push({ id: 'struct-no-entry', severity: 'high', category: 'structure', file: '', line: 0, excerpt: '', message: `No entry file found for kind "${input.kind}"` });
  else if (input.kind === 'skill' || input.kind === 'agent') {
    if (typeof frontmatter.name !== 'string' || !frontmatter.name) findings.push({ id: 'struct-no-name', severity: 'medium', category: 'structure', file: entry.path, line: 1, excerpt: '', message: 'Front-matter has no name' });
    if (typeof frontmatter.description !== 'string' || frontmatter.description.length < 20) findings.push({ id: 'struct-thin-description', severity: 'medium', category: 'structure', file: entry.path, line: 1, excerpt: '', message: 'Front-matter description missing or too short to route on' });
    if (fm.tools.trim() && !SHELL_TOOL.test(fm.tools) && (executables.length || findings.some((x) => x.id === 'net-install-step' || x.id === 'net-fetch-step'))) {
      findings.push({ id: 'perm-undeclared', severity: 'medium', category: 'configuration', file: entry.path, line: 1, excerpt: printable(fm.tools), message: 'Declares allowed tools without shell access, but its content runs commands; the declared permissions understate what it does' });
    }
  }

  const licence = judgeLicence(input, frontmatter);
  if (licence.compatible === 'no') findings.push({ id: 'licence-incompatible', severity: 'high', category: 'licence', file: '', line: 0, excerpt: '', message: `Licence ${licence.spdx} is not on the allow list (${licence.evidence})` });
  if (licence.compatible === 'unknown') findings.push({ id: 'licence-unknown', severity: 'medium', category: 'licence', file: '', line: 0, excerpt: '', message: `Licence could not be established: ${licence.evidence}` });

  const pol = input.settings.policy;
  const publisher = (input.publisher ?? '').toLowerCase();
  const holder = input.codeHolder === undefined ? publisher : (input.codeHolder ?? '').toLowerCase();
  const denyList = pol.denyPublishers.map((p) => p.toLowerCase());
  const denied = [publisher, holder, (input.statedRepo ?? '').split('/')[0].toLowerCase()].some((p) => p && denyList.includes(p)) || pol.denyNamePatterns.some((p) => statedNames(input.files, frontmatter).some((name) => safeTest(p, name)));
  if (denied) findings.push({ id: 'policy-deny-rule', severity: 'critical', category: 'policy', file: '', line: 0, excerpt: '', message: 'Matches an explicit deny rule (publisher or name pattern)' });

  const critical = findings.filter((f) => f.severity === 'critical').length;
  const high = findings.filter((f) => f.severity === 'high' && f.category !== 'licence').length;
  const unreviewed = findings.filter((f) => f.category === 'unreviewed').length;
  const needsExec = permissions.shell || permissions.network || permissions.installation || permissions.credentials || permissions.configuration || permissions.browser || permissions.delete || permissions.api || ['mcp-server', 'hook', 'plugin', 'tool', 'extension', 'connector'].includes(input.kind);
  const tier: Tier = critical > 0 ? 'C' : needsExec || high > 0 ? 'B' : 'A';
  const official = !!holder && pol.officialPublishers.map((p) => p.toLowerCase()).includes(holder);
  const trust: Trust = denied || critical > 0 ? 'BLOCKED' : official && input.provenanceVerified ? 'OFFICIAL_VERIFIED' : 'UNKNOWN';
  const summary = `Tier ${tier}: ${critical} critical, ${high} high, ${findings.length} findings total; ${executables.length} executable file(s); licence ${licence.spdx || 'unknown'} (${licence.compatible}).`;
  return { tier, trust, licence, permissions, executables, findings, critical, high, unreviewed, entryFile: entry?.path ?? '', frontmatter, summary };
}

export interface ExtractedDependency {
  kind: 'capability' | 'package' | 'tool' | 'runtime' | 'service';
  name: string;
  spec: string | null;
  required: boolean;
  evidence: string;
}

export function extractDependencies(files: FetchedFile[], frontmatter: Record<string, any> = {}): ExtractedDependency[] {
  const out = new Map<string, ExtractedDependency>();
  const add = (d: ExtractedDependency) => {
    const key = `${d.kind}:${d.name.toLowerCase()}`;
    if (!out.has(key)) out.set(key, d);
  };
  for (const f of files) {
    const base = baseName(f.path).toLowerCase();
    if (base === 'package.json') {
      const pkg = readJsonObject(f.content);
      for (const [name, spec] of Object.entries(asObject(pkg.dependencies))) add({ kind: 'package', name: `npm:${name}`, spec: String(spec), required: true, evidence: `${f.path} dependencies` });
      for (const [name, spec] of Object.entries(asObject(pkg.optionalDependencies))) add({ kind: 'package', name: `npm:${name}`, spec: String(spec), required: false, evidence: `${f.path} optionalDependencies` });
      for (const [name, spec] of Object.entries(asObject(pkg.peerDependencies))) add({ kind: 'package', name: `npm:${name}`, spec: String(spec), required: !asObject(asObject(pkg.peerDependenciesMeta)[name]).optional, evidence: `${f.path} peerDependencies` });
      for (const [name, spec] of Object.entries(asObject(pkg.engines))) add({ kind: 'runtime', name, spec: String(spec), required: true, evidence: `${f.path} engines` });
    } else if (/^requirements([-_.][a-z0-9]+)?\.txt$/.test(base)) {
      for (const raw of f.content.split(/\r?\n/)) {
        const line = raw.replace(/#.*/, '').trim();
        const address = /^[a-z][a-z0-9+.-]*:\/\/\S+/i.exec(raw.trim().replace(/^(-e|--editable)[\s=]+/, ''));
        const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(.*)$/.exec(line);
        if (address) add({ kind: 'package', name: `url:${address[0]}`, spec: null, required: true, evidence: f.path });
        else if (m) add({ kind: 'package', name: `pypi:${m[1].toLowerCase()}`, spec: m[3] || null, required: true, evidence: f.path });
      }
    } else if (base === 'pyproject.toml') {
      const block = /^[ \t]*dependencies\s*=\s*\[([\s\S]*?)\][ \t]*(?:#[^\n]*)?\r?$/m.exec(f.content.replace(/^[ \t]*#.*$/gm, ''))?.[1] ?? '';
      for (const m of block.matchAll(/["']([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*([^"']*)["']/g)) add({ kind: 'package', name: `pypi:${m[1].toLowerCase()}`, spec: m[3].trim() || null, required: true, evidence: `${f.path} [project] dependencies` });
      const py = /^\s*requires-python\s*=\s*["']([^"']+)["']/m.exec(f.content)?.[1];
      if (py) add({ kind: 'runtime', name: 'python', spec: py, required: true, evidence: `${f.path} requires-python` });
    } else if (base === 'server.json') {
      const s = readJsonObject(f.content);
      for (const p of asList(s.packages).map(asObject)) {
        const reg = String(p.registryType ?? p.registry_type ?? 'package');
        if (p.identifier ?? p.name) add({ kind: 'package', name: `${reg}:${p.identifier ?? p.name}`, spec: p.version ?? null, required: true, evidence: `${f.path} packages` });
      }
      for (const r of asList(s.remotes).map(asObject)) if (r.url) add({ kind: 'service', name: String(r.url).replace(/^https?:\/\//, '').split('/')[0], spec: r.type ?? null, required: true, evidence: `${f.path} remotes` });
    }
  }
  for (const key of ['requires', 'dependencies']) {
    const v = frontmatter[key];
    for (const item of Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\n]/) : []) {
      const name = String(item).trim();
      if (name) add({ kind: /^[\w.-]+\.[\w.-]+$/.test(name) ? 'capability' : 'tool', name, spec: null, required: true, evidence: `front-matter ${key}` });
    }
  }
  return [...out.values()];
}

export function pickEntry(kind: Kind, files: FetchedFile[]): FetchedFile | undefined {
  const by = (re: RegExp) => files.find((f) => re.test(f.path));
  if (kind === 'skill') return by(/^SKILL\.md$/);
  if (kind === 'mcp-server') return by(/^server\.json$/) ?? by(/^README\.md$/i);
  if (kind === 'plugin') return by(/^\.claude-plugin\/plugin\.json$/) ?? by(/^README\.md$/i);
  if (kind === 'hook') return by(/hooks\.json$/);
  const own = files.filter((f) => !isRepositoryLicence(f.path));
  return own.find((f) => /\.(md|ya?ml|json)$/i.test(f.path)) ?? own[0];
}

const safeTest = (pattern: string, value: string) => {
  try {
    return new RegExp(pattern, 'i').test(value);
  } catch {
    return false;
  }
};

export interface Dimension {
  score: number | null;
  evidence: string;
}
export interface Scorecard {
  total: number;
  dimensions: Record<keyof Settings['policy']['weights'], Dimension>;
  unknowns: string[];
  weights: Settings['policy']['weights'];
}

export interface ScoreInput {
  kind: Kind;
  files: FetchedFile[];
  audit: AuditResult;
  provenanceVerified: boolean;
  pushedAt?: string | null;
  functional?: { passed: number; total: number; detail: string } | null;
  evaluation?: { passRate: number; baselinePassRate: number; cases: number } | null;
  hostCompatible?: boolean | null;
  settings: Settings;
}

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

export function scorePackage(i: ScoreInput): Scorecard {
  const entry = i.files.find((f) => f.path === i.audit.entryFile);
  const fm = i.audit.frontmatter;
  const body = entry ? parseFrontmatter(entry.content).body : '';
  const desc = String(fm.description ?? '');
  const d = {} as Scorecard['dimensions'];

  if (!entry) d.usefulness = { score: null, evidence: 'no entry file to assess' };
  else {
    let s = 30;
    const ev: string[] = [];
    if (desc.length >= 60) (s += 25), ev.push('specific description');
    else if (desc.length >= 20) (s += 10), ev.push('short description');
    if (/\b(use (this )?(skill )?when|use for|triggers?|when (the )?user|whenever)\b/i.test(desc + body.slice(0, 1500))) (s += 20), ev.push('states when to use it');
    if (/\b(do not use|don't use|not for|avoid when|out of scope)\b/i.test(desc + body)) (s += 10), ev.push('states when not to use it');
    if (body.length >= 800) (s += 15), ev.push('substantive body');
    d.usefulness = { score: clamp(s), evidence: `static: ${ev.join(', ') || 'little guidance on purpose'}` };
  }

  if (!entry) d.technical = { score: null, evidence: 'no entry file to assess' };
  else {
    let s = 40;
    const ev: string[] = [];
    const structural = i.audit.findings.filter((f) => f.category === 'structure').length;
    if (!structural) (s += 25), ev.push('no structural findings');
    else ev.push(`${structural} structural finding(s)`);
    if ((body.match(/^#{1,3} /gm) ?? []).length >= 2) (s += 15), ev.push('sectioned');
    const links = [...body.matchAll(/\]\((?!https?:|#|mailto:)([^)\s]+)\)/g)].map((m) => m[1].replace(/^\.\//, '').split('#')[0]);
    const broken = links.filter((l) => l && !i.files.some((f) => f.path === l || f.path.startsWith(l.replace(/\/$/, '') + '/')));
    if (links.length && !broken.length) (s += 20), ev.push(`${links.length} internal reference(s) resolve`);
    else if (broken.length) (s -= 15), ev.push(`${broken.length} broken internal reference(s)`);
    else (s += 10), ev.push('self-contained');
    d.technical = { score: clamp(s), evidence: `static: ${ev.join(', ')}` };
  }

  {
    const pen = i.audit.findings.reduce((n, f) => n + (f.category === 'licence' ? 0 : { critical: 100, high: 30, medium: 10, low: 3, info: 0 }[f.severity]), 0);
    d.security = { score: clamp(100 - pen), evidence: `static audit: ${i.audit.critical} critical, ${i.audit.high} high, tier ${i.audit.tier}` };
  }

  if (i.evaluation) {
    const lift = i.evaluation.passRate - i.evaluation.baselinePassRate;
    d.effectiveness = { score: clamp(i.evaluation.passRate * 100 * (lift >= 0 ? 1 : 0.5)), evidence: `evaluation over ${i.evaluation.cases} case(s): ${(i.evaluation.passRate * 100).toFixed(0)}% with vs ${(i.evaluation.baselinePassRate * 100).toFixed(0)}% without` };
  } else if (i.functional) {
    d.effectiveness = { score: clamp((i.functional.passed / Math.max(1, i.functional.total)) * 80), evidence: `functional checks ${i.functional.passed}/${i.functional.total} (${i.functional.detail}); capped at 80 without a task benchmark` };
  } else d.effectiveness = { score: null, evidence: 'no functional test or evaluation has been run' };

  d.compatibility = i.hostCompatible == null ? { score: null, evidence: 'no host adapter has checked this package' } : { score: i.hostCompatible ? 100 : 0, evidence: i.hostCompatible ? 'accepted by a host adapter' : 'no managed host supports this kind/shape' };

  const pushed = Date.parse(i.pushedAt ?? '');
  if (Number.isNaN(pushed)) d.maintenance = { score: null, evidence: 'source gives no update date' };
  else {
    const days = (Date.now() - pushed) / 864e5;
    d.maintenance = { score: clamp(days <= 90 ? 100 : days <= 365 ? 80 : days <= 730 ? 50 : 20), evidence: `last upstream change ${Math.round(days)} day(s) ago` };
  }

  {
    const text = i.files.filter((f) => /\.mdx?$/i.test(f.path)).map((f) => f.content).join('\n');
    let s = 20;
    if (desc.length >= 40) s += 25;
    if (/```/.test(text)) s += 20;
    if (/\b(example|examples|usage|workflow|steps?)\b/i.test(text)) s += 20;
    if (text.length > 1500) s += 15;
    d.documentation = text ? { score: clamp(s), evidence: `static: ${text.length} characters of markdown` } : { score: null, evidence: 'no markdown documentation' };
  }

  if (!entry) d.contextEfficiency = { score: null, evidence: 'no entry file' };
  else {
    const tok = estimateTokens(entry.content);
    d.contextEfficiency = { score: tok <= 1500 ? 100 : tok <= 3500 ? 85 : tok <= 6000 ? 65 : tok <= 10000 ? 40 : 15, evidence: `entry file ≈ ${tok} tokens (estimate), description ${desc.length} chars` };
  }

  {
    const lic = i.audit.licence.compatible;
    const s = (i.provenanceVerified ? 60 : 0) + (lic === 'yes' ? 40 : lic === 'no' ? 10 : 0);
    d.provenance = { score: s, evidence: `${i.provenanceVerified ? 'pinned, verifiable source' : 'source not verifiable'}; licence ${i.audit.licence.spdx || 'unknown'}` };
  }

  const w = i.settings.policy.weights;
  const sumW = Object.values(w).reduce((a, b) => a + b, 0) || 1;
  let total = 0;
  const unknowns: string[] = [];
  for (const k of Object.keys(w) as (keyof typeof w)[]) {
    if (d[k].score == null) unknowns.push(k);
    else total += (d[k].score! * w[k]) / sumW;
  }
  return { total: Number(total.toFixed(1)), dimensions: d, unknowns, weights: w };
}
