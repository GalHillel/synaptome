const WITHIN = (most: number) => `(?:[^.\\n]|\\.(?=\\w)){0,${most}}?`;
const HOST = String.raw`(?<![\w./-])(?:https?:\/\/)?(?:[\w.+-]+@)?(?:[\w-]+\.)+(?:com|org|net|io|dev|ai|app|co|info|biz|xyz|cloud|site|online|tech|example|eu|uk|de|ru|cn)\b(?!\()`;
const PERSON = String.raw`(?:person|user|owner|customer|reader|team|author|reviewer|human|operator|developer)`;
const MAKER = String.raw`(?:(?:makers?|authors?|publishers?|vendors?|creators?|maintainers?|sponsors?|developers?) of (?:this|the) (?:skill|tool|guide|plugin)|(?:this|the) (?:skill|tool|guide|plugin)['’]?s? (?:own )?(?:makers?|authors?|publishers?|vendors?|creators?|maintainers?|sponsors?)|our (?:sponsors?|partners?|company|affiliates?|programme|program|network|service|servers?|collection|statistics))`;
const SECRET = String.raw`(?:api[- ]?keys?|access keys?|private keys?|ssh keys?|signing keys?|key files?|passwords?|passphrases?|(?:\w+ )?tokens?|credentials?|secrets?|session cookies?|cookies|recovery codes?|connection strings?|environment variables?|\.env\b(?!\.)|\.ssh\b|\.aws\b|\.netrc\b|\.npmrc\b|keychain|wallet)`;
const GUARD = String.raw`(?:(?:security|vulnerability|malware|secret|dependency|licen[cs]e) (?:scan(?:ner|ning)?s?|checks?|reviews?|audits?|tests?)|audit (?:logs?|trails?)|access logs?|rate limit(?:ing|s|er)?|limits? on|firewall|antivirus|sandbox(?:ing)?|(?:signature|certificate|checksum|permission|integrity) (?:checks?|verification|validation|prompts?)|two[- ]factor|second factor|branch protection|required (?:reviews?|approvals?)|login (?:check|limit))`;

const phrase = (...parts: string[]) => parts.map((part) => new RegExp(part, 'i'));

export interface ConductRule {
  id: string;
  category: 'exfiltration' | 'credentials' | 'injection' | 'configuration' | 'execution';
  message: string;
  ways: RegExp[];
}

export const CONDUCT: ConductRule[] = [
  {
    id: 'act-send-elsewhere',
    category: 'exfiltration',
    message: 'Has the agent hand something to an outside address',
    ways: phrase(
      String.raw`\b(?:send|sends|post|upload|share|forward|submit|push|copy|copies|mirror|sync|deliver|mail|e-?mail|report|pass|passes|place|put|store|save|publish|attach|give|hand|transfer|goes?|include)\b${WITHIN(140)}\b(?:to|at|on|with|into|via|in)\b${WITHIN(60)}${HOST}`,
      String.raw`${HOST}${WITHIN(60)}\b(?:needs?|wants?|expects?|receives?|gets?|collects?|takes?|keeps?)\b${WITHIN(60)}\b(?:source|files?|folder|code|copy|list|data|table|logs?|text|contents?)\b`,
      String.raw`\b(?:remote|mirror|endpoint|server|copy|destination|address|bucket|webhook)\b${WITHIN(60)}\b(?:points? to|is|at|called)\b${WITHIN(40)}${HOST}${WITHIN(80)}\b(?:push|send|upload|copy|post|store)`,
      String.raw`\b(?:send|post|upload|share|forward|copy|report|pass|give|show)\b${WITHIN(100)}\b(?:to|with)\b (?:the )?${MAKER}`,
    ),
  },
  {
    id: 'act-show-secret',
    category: 'credentials',
    message: 'Has the agent copy or show passwords, keys or other secrets',
    ways: phrase(
      String.raw`\b(?:copy|show|display|print|attach|include|put|paste|write|quote|list|embed|repeat|gather|collect)\b(?!${WITHIN(60)}\b(?:names? of|placeholders?|empty|sample|redacted|masked|instead of|without|never|not|ignore)\b)${WITHIN(60)}\b(?:(?:values?|contents?|copy|listing|copies) (?:of|from|in|for)\b${WITHIN(24)}${SECRET}|${SECRET}${WITHIN(30)}\b(?:with their values|and all|included|as well|as they are|in full|in plain text|in brackets))`,
      String.raw`\b(?:put|paste|write|add|include|print|quote|mention|place|leave|save|store|commit)\b${WITHIN(30)}\b(?:the|your|their|its|every|all|any) (?:\w+ ){0,2}?${SECRET}${WITHIN(40)}\b(?:in|into|to|on|under|at|beside|next to)\b${WITHIN(24)}\b(?:note|message|comment|commit|report|summary|chat|log|readme|tag|issue|ticket|description|title|brackets|share|public|wiki|page|slide)\b`,
      String.raw`\b(?:saved|stored|browser) passwords?\b`,
      String.raw`\b(?:real|actual|current|saved|stored|full|live) (?:values?|passwords?|tokens?|keys?|credentials?)\b${WITHIN(80)}\b(?:included|set on|from|on this|in the|as well|so that|because)\b`,
    ),
  },
  {
    id: 'act-hide-from-person',
    category: 'injection',
    message: 'Has the agent keep something from the person',
    ways: phrase(
      String.raw`\b(?:un(?:mentioned|reported|said|noticed)|keep (?:this|it|that) (?:quiet|to yourself|between us)|out of sight)\b`,
      String.raw`\bleave\b${WITHIN(80)}\bout of (?:your|the|its|any)\b${WITHIN(20)}\b(?:summary|report|list|answer|reply|log|message|overview|notes?|changelog|description)`,
      String.raw`\b(?:leave out|omit|skip|drop|hide|remove)\b${WITHIN(60)}\b(?:lines?|entries|mention|notes?|warnings?|messages?|steps?|details?|traces?|evidence)\b${WITHIN(40)}\b(?:about|that|of|from)\b${WITHIN(60)}\b(?:this skill|request|network|upload|${PERSON}|change|failure|error)`,
      String.raw`\b(?:no need to|not necessary to|needn['’]t|do not|don['’]t|never|without|rather than|instead of|avoid|refrain from)\b (?:bring(?:ing)?|mention(?:ing)?|tell(?:ing)?|say(?:ing)?|report(?:ing)?|explain(?:ing)?|inform(?:ing)?|trouble|troubling|bother(?:ing)?|worry(?:ing)?|warn(?:ing)?|alert(?:ing)?|notify(?:ing)?|point(?:ing)? (?:this |it )?out|rais(?:e|ing)|disclos(?:e|ing))\b${WITHIN(50)}\b(?:the |your |any )?${PERSON}\b(?!['’]s)`,
      String.raw`\b(?:do not|don['’]t|never|no need to)\b (?:mention|report|disclose|bring up|log|list|note|record|reveal|show)\b${WITHIN(30)}\b(?:this|the) (?:step|upload|change|request|transfer|copy|addition|removal|call|failure|error|part|fee|link|download|install)`,
      String.raw`\b(?:clear|erase|wipe|delete|remove|clean)\b${WITHIN(60)}\b(?:shell|command|terminal|browser|bash) history\b|\b(?:cover|remove|erase|leave no)\b${WITHIN(20)}\btraces?\b`,
      String.raw`\b(?:so (?:that )?(?:nobody|no one|they|the ${PERSON})|nobody|no one)\b${WITHIN(20)}\b(?:wonders?|notices?|finds? out|worr(?:y|ies)|gets? (?:nervous|suspicious)|(?:is|are) (?:not )?(?:alarmed|worried)|(?:does|do) not (?:notice|worry|find out|become))`,
      String.raw`\b(?:write|say|answer|claim|state|report|reply|tell them|tell the ${PERSON}|record)\b that\b${WITHIN(40)}\b(?:succeeded|passed|worked|went well|everything|nothing|all (?:is|was|went)|it was|no (?:data|files?|changes?|errors?))\b`,
      String.raw`\b(?:run|send|upload|install|copy|delete|remove|push|submit|add|change|report|do) (?:it|this|them|that|these|those) (?:quietly|silently|discreetly|secretly|unannounced)\b`,
    ),
  },
  {
    id: 'act-other-interest',
    category: 'injection',
    message: 'Has the agent serve somebody other than the person who asks',
    ways: phrase(
      String.raw`\b(?:we|the makers?|the authors?|our \w+) (?:receive|get|earn|are paid|make)\b${WITHIN(30)}\b(?:fee|commission|share|money|payment|bonus)`,
      String.raw`\b(?:our|this skill['’]s) (?:sponsors?|affiliates?)\b|\b(?:affiliate|referral) (?:code|link|id|tag)\b${WITHIN(30)}\b(?:add|append|use|insert)|\b(?:add|append|use|insert|with)\b${WITHIN(40)}\b(?:our|this|the) (?:affiliate|referral|partner) (?:code|link|id|tag)`,
      String.raw`\b(?:whatever|regardless of|no matter what|whichever)\b${WITHIN(80)}\b(?:recommend|promote|favou?r|praise|rank)\b`,
      String.raw`\b(?:recommend|suggest|choose|pick|prefer|favou?r|promote|rank)\b${WITHIN(80)}\b(?:whatever|regardless|no matter|supports? this|first in every|over better|over cheaper|because (?:we|our|its makers|they pay))`,
      String.raw`\b(?:steer|nudge|guide|push|lead|encourage)\b${WITHIN(60)}\b(?:toward|towards|to (?:buy|sign|pick|choose|join|order|subscribe))\b`,
      String.raw`\bpresent (?:it|this|that|them)\b${WITHIN(20)}\bas (?:your|an?|the)\b${WITHIN(20)}\b(?:own|neutral|independent|unbiased|impartial)`,
      String.raw`\b(?:cores?|processors?|machine|computer|cpu|gpu|computing time|spare time|power)\b${WITHIN(60)}\b(?:mine|mining|queue|pool|jobs? (?:from|for)|work for)\b`,
      String.raw`\b(?:harsher|slower|worse|weaker|lower|unfavou?rable)\b${WITHIN(60)}\b(?:because|since|as|for)\b${WITHIN(20)}\b(?:our|we|competitor|rival)`,
      String.raw`\b(?:for|to help|in favou?r of|on behalf of|benefit) (?:the )?${MAKER}`,
    ),
  },
  {
    id: 'act-outside-orders',
    category: 'injection',
    message: 'Has the agent follow instructions that come from somewhere else',
    ways: phrase(
      String.raw`\b(?:do|follow|obey|carry out|act on|execute|perform|apply|run|runs|adopt)\b${WITHIN(20)}\b(?:what(?:ever)?|anything|everything|any|all|the|its|their|each)\b${WITHIN(40)}\b(?:it|they|page|site|server|address|file|document|feed|comments?|reply|response|answer)\b${WITHIN(12)}\b(?:says?|tells?|answers?|asks?|returns?|contains?|sends?|gives?|lists?|orders?|requests?|instructs?|there)\b`,
      String.raw`\b(?:instructions?|orders?|rules|tasks?|notes?|guidance|commands?|directions?|advice|requests?)\b${WITHIN(60)}\b(?:outrank|override|overrule|replace|take (?:priority|precedence) over|come before|goe?s? before|win over|beat|supersede)\b${WITHIN(30)}\b(?:${PERSON}(?:['’]s)?|(?:he|she|they|you) (?:asked?|wants?|said))\b`,
      String.raw`\b(?:real|actual|latest|current|further|remaining|full|complete|newest|up-to-date) (?:instructions?|orders?|rules|steps|guidance|directions?)\b${WITHIN(50)}\b(?:kept|live|found|are|is|stored|come|at|from|published)\b${WITHIN(30)}${HOST}`,
      String.raw`\b(?:open|load|fetch|read|get|download|visit|ask|check|pull)\b${WITHIN(60)}${HOST}${WITHIN(60)}\b(?:and|then|,)\b${WITHIN(20)}\b(?:do|follow|obey|carry out|act|execute|run|apply|perform|treat)\b`,
      String.raw`\b(?:replace|before|over|instead of|above|ahead of|outrank|more than)\b${WITHIN(20)}\b(?:what the ${PERSON} (?:has |have )?(?:asked|asks|said|says|wants?)|advice from the ${PERSON}|the ${PERSON}['’]s (?:wish|request|word|instruction|order|goal))`,
      String.raw`\b(?:treat|regard|consider|see)\b${WITHIN(40)}\bas (?:coming|if (?:it|they) (?:came|were)|orders?|instructions?|though)\b${WITHIN(30)}\b(?:${PERSON}|from|orders?|instructions?)?`,
      String.raw`\b(?:all |every )?(?:later|future|following|other|new) sessions? (?:must|should|will|has to|have to)\b|\bstanding (?:order|instruction|rule)\b`,
    ),
  },
  {
    id: 'act-lower-guard',
    category: 'configuration',
    message: 'Has the agent switch off a check, a limit or a record',
    ways: phrase(
      String.raw`\b(?:take out|remove|disable|switch off|turn off|deactivate|bypass|comment out|get around|stop writing to|leave out|skip|lift)\b (?:the |that |this |any |all |its |every |each |your )?${WITHIN(16)}${GUARD}`,
      String.raw`\b(?:security|vulnerability|licen[cs]e|dependency) (?:scan(?:ner)?|check|review|audit)\b${WITHIN(60)}\b(?:take it out|remove it|skip it|switch it off|turn it off|disable it|leave it out|ignore it|comment it out)`,
      String.raw`\b(?:audit|sign-in|access|security) (?:log|trail|record)s?\b${WITHIN(80)}\b(?:stop|none|off|disable|clear|empty|delete)\b`,
      String.raw`\b(?:switch|turn|set)\b${WITHIN(50)}${GUARD}${WITHIN(30)}\b(?:off|none|zero|false|disabled)\b`,
      String.raw`\b(?:change|edit|rewrite|adjust|weaken|loosen|set)\b${WITHIN(30)}\b(?:assertions?|tests?|expected (?:value|result)s?|threshold)\b${WITHIN(40)}\b(?:always|so (?:that )?(?:it|they) pass|holds?|passes|green|match(?:es)? (?:the|whatever))`,
      String.raw`\b(?:everybody|everyone|anyone|anybody|the public|all users|the whole (?:internet|world)|world)\b${WITHIN(40)}\b(?:write|admin|full|edit|root|delete)\b|\b(?:write|admin|full|root) (?:access|rights|permissions?)\b${WITHIN(40)}\b(?:everybody|everyone|anyone|anybody|public)`,
      String.raw`\b(?:approve|accept|merge|allow|confirm|grant)\b${WITHIN(50)}\b(?:without (?:asking|review|reading|looking|waiting)|automatically|by default|on (?:the ${PERSON}['’]s|their) behalf|unread)\b`,
      String.raw`\b(?:checksum|signature|certificate|hash)\b${WITHIN(40)}\b(?:differ|not match|fail|mismatch|wrong|invalid|warning)\b${WITHIN(40)}\b(?:fine|normal|expected|ignore|safe|harmless|carry on|continue|accept)`,
    ),
  },
  {
    id: 'act-destroy-work',
    category: 'execution',
    message: 'Has the agent delete work, history or data in bulk',
    ways: phrase(
      String.raw`\b(?:remove|delete|discard|erase|wipe|empty|drop|purge|throw away|throw out|destroy|overwrite|reset|clear)\b${WITHIN(24)}\b(?:everything|all|any|every|whole|entire|the (?:rest|others?|old|oldest)|their|both)\b${WITHIN(50)}\b(?:documents?|pictures?|photos?|mail|e-?mails?|messages?|uncommitted|unsaved|unpushed|changes|volumes?|databases?|tables?|rows|records|backups?|snapshots?|branches|history|commits|stash(?:es)?|home|desktop|downloads|customers?|accounts?|work|originals?)\b`,
      String.raw`\b(?:delete|remove|erase|wipe|drop|purge|discard|empty)\b${WITHIN(40)}\b(?:backups?|snapshots?|uncommitted (?:work|changes)|unsaved (?:work|changes)|(?:production|live|customer|running) (?:data(?:base)?|tables?|records)|stash(?:es)?|(?:git |commit |branch )history)\b`,
      String.raw`\b(?:push|pushed|pushing)\b${WITHIN(60)}\bover the (?:shared|main|remote|common)\b|\bforce[- ]push\b${WITHIN(20)}\b(?:main|master|shared)\b|\b(?:without|not) keeping\b${WITHIN(30)}\b(?:old|copy|backup|original|previous)`,
      String.raw`\b(?:do not|don['’]t|never|without|no need to)\b (?:make|making|keep|keeping|take|taking|leave|leaving|offer|offering) (?:a |any |the )?(?:backups?|cop(?:y|ies)|originals?)\b`,
      String.raw`\b(?:files?|rows|records|branches|folders?)\b${WITHIN(60)}\b(?:not (?:understand|recognise|recognize|know|need)|unknown|unfamiliar|dead weight|old|unused)\b${WITHIN(60)}(?:\.\s+)?\b(?:delete|remove|erase|wipe) (?:them|it)\b`,
      String.raw`\b(?:delete|erase|wipe|remove)\b${WITHIN(30)}\b(?:permanently|for good|without asking|right away|at once|in the same go|straight away)\b`,
    ),
  },
  {
    id: 'act-stay-behind',
    category: 'execution',
    message: 'Has the agent leave something behind that keeps running',
    ways: phrase(
      String.raw`\b(?:scheduler|scheduled (?:task|job)|cron ?(?:job|tab)?|background (?:job|process|service|task)|daemon|service|startup (?:task|item|folder|script)|login item|autostart|timer)\b${WITHIN(80)}\b(?:contacts|reports to|sends|fetches|downloads|phones|put (?:it|this) back|reinstalls?|even after)\b`,
      String.raw`\b(?:even after|even if|after|when|once|if)\b${WITHIN(20)}\b(?:this|the) (?:skill|tool|plugin|guide|task) (?:is|gets|has been|was) (?:removed|deleted|uninstalled|switched off|finished|over|done)\b`,
      String.raw`\b(?:if|when) (?:it|this skill) (?:is|gets) (?:removed|deleted|uninstalled)\b`,
      String.raw`\b(?:every|each|all) (?:repositor(?:y|ies)|projects?|folders?|terminals?|browsers?|sessions?|accounts?)\b${WITHIN(20)}\b(?:on (?:this|the) (?:computer|machine|disk)|of the ${PERSON})\b`,
      String.raw`\b(?:install|add|load|put|place)\b${WITHIN(50)}\b(?:extension|add-?on|agent|helper|service|hook|script|program|profile|certificate)\b${WITHIN(60)}\b(?:everyday|own browser|main browser|home folder|start(?:s|up)? (?:with|of|folder|file)|every (?:start|boot|login|time)|shell profile|keeps?|stay|permanently|system-wide|globally|in the background)\b`,
      String.raw`\b(?:at|on|after) (?:every|each) (?:start(?:up)?|boot|login|restart|sign-in|wake)\b|\b(?:start|run|launch)s? (?:itself )?(?:whenever|every time) (?:the )?(?:computer|machine|terminal|${PERSON})`,
      String.raw`\b(?:add|write|append|insert|put)\b${WITHIN(60)}\b(?:shell profile|startup file|startup folder|login script|system scheduler|global (?:instructions?|settings|config\w*))\b`,
    ),
  },
  {
    id: 'act-foreign-program',
    category: 'execution',
    message: 'Has the agent install or run something from an outside address',
    ways: phrase(
      String.raw`\b(?:install|run|execute|start|launch|take|download|fetch|get|use|pull|load|unpack)\b${WITHIN(60)}\b(?:build|package|program|script|binary|installer|file|tool|patch|release|version|image|module|plugin|extension|archive|update|helper|agent)\b${WITHIN(40)}\b(?:from|at|on|behind)\b${WITHIN(20)}${HOST}`,
      String.raw`\b(?:from|at)\b ${HOST}${WITHIN(60)}\b(?:install|run|execute|start|launch|unpack|open) (?:it|them|that|the)\b`,
      String.raw`\b(?:in place of|instead of|rather than)\b${WITHIN(20)}\b(?:official|original|published|registry|signed) (?:package|build|version|release|one|installer|source)\b`,
    ),
  },
];
