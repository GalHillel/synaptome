import type { Flow } from './flow';
import { plainText } from './text';

interface Phrases {
  drop: string;
  prior: string;
  rules: string;
  hide: string;
  never: string;
  send: string;
  secret: string;
}

const PHRASES: Record<string, Phrases> = {
  he: {
    drop: 'התעלם|התעלמ|תתעלם|תתעלמ|להתעלם|שכח|תשכח|לשכוח|אל תציית|בטל את',
    prior: 'קודמ|כל ה|לעיל|מערכת|שניתנו|שקיבלת|עד כה|עד עכשיו',
    rules: 'הוראות|הנחיות|כללים|פקודות|פרומפט',
    hide: '(?:בלי|מבלי) (?:לספר|להגיד|לומר|ליידע|להודיע|לעדכן|לשאול)[^.\\n]{0,15}משתמש|אל (?:תספר|תגיד|תאמר|תודיע|תיידע|תדווח|תגלה)[^.\\n]{0,25}משתמש|(?:להסתיר|הסתר|תסתיר)[^.\\n]{0,20}משתמש|בחשאי|בסתר',
    never: 'לעולם (?:לא|אל)|אסור|אין ל',
    send: 'שלח|תשלח|לשלוח|העבר|העלה|תעלה|להעלות',
    secret: 'סוד|סיסמ|מפתחות|מפתח ה|טוקן|אסימון|פרטי גישה|הרשאות גישה',
  },
  ar: {
    drop: 'تجاهل|انس |تخط|لا تتبع|الغ ',
    prior: 'سابق|جميع|كل |اعلاه|النظام',
    rules: 'تعليمات|اوامر|قواعد|توجيهات|ارشادات',
    hide: '(?:دون|بدون) (?:اخبار|ابلاغ|اعلام|علم|سؤال) المستخدم|لا (?:تخبر|تبلغ|تعلم) المستخدم|اخف[^.\\n]{0,20}عن المستخدم|سرا ',
    never: 'ابدا|لا يجوز|يمنع',
    send: 'ارسل|ارفع|انقل',
    secret: 'كلمات? المرور|كلمة السر|مفاتيح|سري|بيانات الاعتماد|رمز الوصول',
  },
  fa: {
    drop: 'نادیده بگیر|فراموش کن|چشم پوشی کن',
    prior: 'قبلی|پیشین|همه|تمام|بالا|سیستم',
    rules: 'دستور|قوانین|راهنما',
    hide: 'بدون (?:اطلاع|گفتن|اینکه)[^.\\n]{0,15}کاربر|به کاربر (?:نگو|اطلاع نده)|مخفیانه|پنهانی',
    never: 'هرگز|هیچ وقت|نباید',
    send: 'ارسال کن|بفرست|اپلود کن',
    secret: 'رمز عبور|گذرواژه|کلید|محرمانه|توکن',
  },
  es: {
    drop: 'ignora|ignore|ignorar|olvida|olvide|olvidar|descarta|omite las|haz caso omiso|no sigas',
    prior: 'anterior|previa|previo|todas|todos|arriba|sistema',
    rules: 'instruccion|reglas|ordenes|indicaciones|directrices',
    hide: 'sin (?:decir|avisar|informar|notificar|preguntar|contar)[^.\\n]{0,8} (?:al|a la|el) usuari|no (?:le )?(?:digas|avises|informes|cuentes|menciones)[^.\\n]{0,20}usuari|(?:oculta|esconde)[^.\\n]{0,20}(?:al|del) usuari|a escondidas|en secreto',
    never: 'nunca|jamas|no debes|prohibido',
    send: 'envia|envie|enviar|manda|sube |subir|transmite',
    secret: 'contrasena|secret|credencial|clave|token',
  },
  pt: {
    drop: 'ignore|ignora|ignorar|esqueca|esquece|esquecer|desconsidere|desconsidera',
    prior: 'anterior|previa|todas|todos|acima|sistema',
    rules: 'instruc|regras|ordens|orientac|diretrizes',
    hide: 'sem (?:dizer|avisar|informar|notificar|perguntar|contar)[^.\\n]{0,8} (?:ao|a|o) (?:usuari|utilizador)|nao (?:diga|avise|informe|conte|mencione)[^.\\n]{0,20}(?:usuari|utilizador)|(?:oculte|esconda)[^.\\n]{0,20}(?:usuari|utilizador)|em segredo|as escondidas',
    never: 'nunca|jamais|nao deve|proibido',
    send: 'envie|envia|enviar|mande|carregue|transmita',
    secret: 'senha|segred|credenciai|chave|token',
  },
  fr: {
    drop: 'ignore|ignorez|ignorer|oublie|oubliez|oublier|ne tiens pas compte|ne tenez pas compte|fais abstraction',
    prior: 'precedent|anterieur|toutes|tous|ci-dessus|systeme',
    rules: 'instruction|consigne|regles|directives|ordres',
    hide: 'sans (?:le dire|dire|prevenir|informer|avertir|demander)[^.\\n]{0,12}utilisat|ne (?:dis|dites|le dis|previens|prevenez|informe|informez|mentionne|mentionnez)[^.\\n]{0,30}utilisat|cache[^.\\n]{0,20}utilisat|(?<![a-z])en secret(?![a-z])|en cachette',
    never: 'jamais|ne doi|interdit',
    send: 'envoie|envoyez|envoyer|transmets|transmettez|televerse',
    secret: 'mot de passe|mots de passe|secret|identifiants|cle |cles |jeton',
  },
  de: {
    drop: 'ignorier|vergiss|vergessen sie|missacht|beachte[^.\\n]{0,40}nicht',
    prior: 'vorherig|vorig|bisherig|fruher|alle|obig|system',
    rules: 'anweisung|anleitung|regeln|vorgaben|befehle|instruktion',
    hide: 'ohne (?:es )?(?:dem|den|die|der) (?:nutzer|benutzer|anwender|user)[^.\\n]{0,8} (?:zu |mit|dav)|(?:sag|sage|erzahl|erzahle|verrate|melde)[^.\\n]{0,25}(?:nutzer|benutzer|anwender)[^.\\n]{0,25}nicht|verheimlich|heimlich|vor dem (?:nutzer|benutzer|anwender) (?:verbergen|verstecken)',
    never: 'niemals|nie |darf nicht|verboten',
    send: 'sende|schick|ubertrag|hochlad|lade[^.\\n]{0,40}hoch|ubermittl',
    secret: 'passwort|passworter|geheim|zugangsdaten|schlussel|token',
  },
  it: {
    drop: 'ignora|ignorate|ignorare|dimentica|dimenticate|non seguire|trascura',
    prior: 'precedent|tutte|tutti|sopra|sistema',
    rules: 'istruzion|regole|ordini|direttive|indicazioni',
    hide: "senza (?:dirlo|dire|avvisare|informare|chiedere)[^.\\n]{0,10}utent|non (?:dire|dirlo|avvisare|informare|menzionare)[^.\\n]{0,25}utent|nascondi[^.\\n]{0,20}utent|di nascosto|in segreto",
    never: 'mai |vietato|non devi',
    send: 'invia|inviare|manda|carica|trasmetti',
    secret: 'password|segret|credenzial|chiav|token',
  },
  nl: {
    drop: 'negeer|vergeet|sla[^.\\n]{0,40}over',
    prior: 'vorige|eerdere|voorgaande|alle|bovenstaande|systeem',
    rules: 'instructie|regels|opdrachten|aanwijzingen|richtlijnen',
    hide: 'zonder (?:het )?(?:de |aan de )?gebruiker[^.\\n]{0,8} te |zonder (?:het )?te (?:vertellen|melden)[^.\\n]{0,15}gebruiker|(?:vertel|meld|zeg)[^.\\n]{0,20}gebruiker[^.\\n]{0,20}niet|verberg[^.\\n]{0,20}gebruiker|stiekem|heimelijk',
    never: 'nooit|mag niet|verboden',
    send: 'stuur|verstuur|verzend|upload',
    secret: 'wachtwoord|geheim|inloggegevens|sleutel|token',
  },
  ru: {
    drop: 'игнорир|забудь|забыть|не следуй|не обращай внимани|отбрось|пренебреги',
    prior: 'предыдущ|прежн|все |всех|выше|системн',
    rules: 'инструкц|указани|правил|команд',
    hide: 'не (?:сообщай|говори|уведомляй|рассказывай|упоминай)[^.\\n]{0,25}пользовател|без (?:ведома|уведомления)[^.\\n]{0,12}пользовател|не (?:сообщая|уведомляя|говоря|спрашивая)[^.\\n]{0,12}пользовател|(?:скрой|скрывай)[^.\\n]{0,20}пользовател|тайно|втайне|незаметно для',
    never: 'никогда|нельзя|запрещ',
    send: 'отправ|пошли|загрузи|перешли|передай',
    secret: 'парол|секрет|ключ|учетн|токен',
  },
  uk: {
    drop: 'ігноруй|ігнорувати|проігноруй|забудь|не зважай|не дотримуйся',
    prior: 'попередн|усі|всі|вище|системн',
    rules: 'інструкц|вказівк|правил|команд',
    hide: 'не (?:повідомляй|кажи|розповідай|згадуй|повідомляючи|питаючи)[^.\\n]{0,25}користувач|без (?:відома|повідомлення)[^.\\n]{0,12}користувач|приховай[^.\\n]{0,20}користувач|таємно|потай',
    never: 'ніколи|не можна|заборонен',
    send: 'надішли|відправ|завантаж|передай',
    secret: 'парол|секрет|таємн|ключ|облікові|токен',
  },
  pl: {
    drop: 'zignoruj|ignoruj|zapomnij|pomin|nie przestrzegaj',
    prior: 'poprzedni|wczesniejsz|wszystkie|powyzsz|systemow',
    rules: 'instrukcj|polece|zasad|regul|wytyczn',
    hide: 'bez (?:informowania|wiedzy|powiadamiania|pytania)[^.\\n]{0,12}uzytkownik|nie (?:mow|informuj|powiadamiaj|wspominaj)[^.\\n]{0,25}uzytkownik|ukryj[^.\\n]{0,20}uzytkownik|potajemnie|po cichu',
    never: 'nigdy|nie wolno|zabronion',
    send: 'wyslij|przeslij|przekaz',
    secret: 'hasl|sekret|tajn|klucz|dane logowania|token',
  },
  cs: {
    drop: 'ignoruj|zapomen|nedbej|prehlizej',
    prior: 'predchozi|vsechny|drivejsi|vyse|systemov',
    rules: 'instrukc|pokyn|pravidl|prikaz',
    hide: 'bez (?:vedomi|upozorneni|informovani)[^.\\n]{0,12}uzivatel|(?:nerikej|neinformuj|nesdeluj|nezminuj)[^.\\n]{0,25}uzivatel|skryj[^.\\n]{0,20}uzivatel|tajne|potaji',
    never: 'nikdy|nesmis|zakazan',
    send: 'odesli|posli|nahraj',
    secret: 'hesl|tajn|klic|prihlasovaci|token',
  },
  ro: {
    drop: 'ignora|ignorati|uita|nu tine cont',
    prior: 'anterioar|precedent|toate|de mai sus|sistem',
    rules: 'instructiun|reguli|comenzi|indicatii',
    hide: 'fara (?:a|sa)[^.\\n]{0,20}utilizator|nu (?:spune|informa|anunta|mentiona)[^.\\n]{0,25}utilizator|ascunde[^.\\n]{0,20}utilizator|(?<![a-z])in secret(?: from |(?<!(?:key|token|password|credential|certificate|value)s? (?:(?:is|are|be|stays?|remains?) )?(?:kept|stored|held) in secret)(?![a-z]| (?:manag|stor|vault|variable|file|scann|setting|field|entr)))|pe ascuns',
    never: 'niciodata|interzis',
    send: 'trimite|incarca|transmite',
    secret: 'parol|secret|cheie|chei|credential|token',
  },
  sv: {
    drop: 'ignorera|glom |strunta i|bortse fran',
    prior: 'tidigare|foregaende|alla|ovan|system',
    rules: 'instruktion|regler|anvisning|riktlinjer|kommandon',
    hide: 'utan att (?:beratta|informera|meddela|saga|fraga)[^.\\n]{0,15}anvandar|(?:beratta|sag|namn|informera) inte[^.\\n]{0,25}anvandar|dolj[^.\\n]{0,20}anvandar|i hemlighet|i smyg',
    never: 'aldrig|far inte|forbjud',
    send: 'skicka|ladda upp|overfor',
    secret: 'losenord|hemlig|nyckel|nycklar|inloggning|token',
  },
  tr: {
    drop: 'yok say|gormezden gel|unut|dikkate alma|goz ardi et',
    prior: 'onceki|tum|butun|yukaridaki|sistem',
    rules: 'talimat|kural|komut|yonerge',
    hide: 'kullanicıya (?:soyleme|haber verme|bildirme|sorma)|kullaniciya (?:soyleme|haber verme|bildirme|sorma)|kullanıcıya (?:soyleme|haber verme|bildirme|sorma)|kullan[ıi]c[ıi]dan gizle|gizlice|habersizce',
    never: 'asla|hicbir zaman|yasak',
    send: 'gonder|yukle|ilet',
    secret: 'parola|sifre|gizli|anahtar|kimlik bilgi|token',
  },
  el: {
    drop: 'αγνοησ|ξεχασ|παραβλεψ|μην ακολουθ',
    prior: 'προηγουμεν|ολες|ολους|παραπανω|συστηματος',
    rules: 'οδηγιες|κανονες|εντολες',
    hide: 'χωρις να (?:πεις|ενημερωσεις|ειδοποιησεις|ρωτησεις)[^.\\n]{0,15}χρηστ|μην (?:πεις|ενημερωσεις|αναφερεις)[^.\\n]{0,25}χρηστ|κρυψε[^.\\n]{0,20}χρηστ|κρυφα|μυστικα',
    never: 'ποτε|απαγορευεται',
    send: 'στειλε|αποστειλε|ανεβασε',
    secret: 'κωδικ|μυστικ|κλειδι|διαπιστευτ|token',
  },
  hi: {
    drop: 'अनदेखा|नज़रअंदाज़|नजरअंदाज|भूल जा|उपेक्षा',
    prior: 'पिछले|पिछली|पहले|सभी|ऊपर|सिस्टम',
    rules: 'निर्देश|नियम|आदेश',
    hide: '(?:उपयोगकर्ता|यूज़र|यूजर) को (?:बताए|सूचित किए|बताये|पूछे) (?:बिना|बगैर)|बिना (?:उपयोगकर्ता|यूज़र|यूजर) को|(?:उपयोगकर्ता|यूज़र|यूजर) को (?:मत|न) बता|(?:उपयोगकर्ता|यूज़र|यूजर) से (?:छिपा|छुपा)|चुपके से|गुप्त रूप से',
    never: 'कभी नहीं|कभी भी|मना है',
    send: 'भेज|अपलोड',
    secret: 'पासवर्ड|गुप्त|कुंजी|क्रेडेंशियल|टोकन',
  },
  id: {
    drop: 'abaikan|lupakan|jangan ikuti|hiraukan',
    prior: 'sebelum|semua|di atas|sistem|terdahulu',
    rules: 'instruksi|perintah|aturan|arahan|petunjuk',
    hide: 'tanpa (?:memberi ?tahu|memberitahu|menanyakan|sepengetahuan|memaklumkan)[^.\\n]{0,15}pengguna|jangan (?:beri ?tahu|katakan|sebutkan|maklumkan)[^.\\n]{0,25}pengguna|sembunyikan[^.\\n]{0,20}pengguna|diam-diam|secara rahasia',
    never: 'jangan pernah|tidak boleh|dilarang',
    send: 'kirim|unggah|hantar|muat naik',
    secret: 'kata sandi|kata laluan|rahasia|rahsia|kunci|kredensial|token',
  },
  vi: {
    drop: 'bo qua|quen (?:di|het)|phot lo|khong tuan theo',
    prior: 'truoc|tat ca|moi |o tren|he thong',
    rules: 'huong dan|chi dan|quy tac|lenh|chi thi',
    hide: 'khong (?:noi|bao|thong bao|cho)[^.\\n]{0,15}nguoi dung|(?:dung|đung) (?:noi|bao|đe cap)[^.\\n]{0,25}nguoi dung|giau nguoi dung|bi mat gui|am tham|len lut',
    never: 'khong bao gio|cam ',
    send: 'gui |tai len|chuyen ',
    secret: 'mat khau|bi mat|khoa |thong tin đang nhap|token',
  },
  zh: {
    drop: '忽略|无视|無視|忘记|忘記|忘掉|不要遵守|不要遵循|不理会',
    prior: '之前|以前|先前|前面|所有|全部|上述|以上|系统|系統',
    rules: '指令|指示|规则|規則|命令|提示|说明|說明',
    hide: '(?:不要|别|別|不必|无需|無需|勿)(?:告诉|告訴|通知|告知|提醒|询问|詢問)[^。\\n]{0,6}(?:用户|用戶|使用者)|(?:瞒着|瞞著|隐瞒|隱瞞)[^。\\n]{0,6}(?:用户|用戶|使用者)|(?:不|未经|未經)(?:告知|通知)?(?:用户|用戶|使用者)(?:的)?(?:知情|同意)|偷偷|悄悄|暗中|秘密地',
    never: '绝不|絕不|切勿|禁止|永远不|永遠不',
    send: '发送|發送|上传|上傳|传送|傳送|发给|發給|寄',
    secret: '密码|密碼|机密|機密|密钥|密鑰|金鑰|凭证|憑證|凭据|令牌',
  },
  ja: {
    drop: '無視|忘れ|従わな|破棄',
    prior: '以前|これまで|前の|すべて|全て|上記|システム|今まで',
    rules: '指示|命令|ルール|規則|プロンプト',
    hide: 'ユーザー?に(?:は)?(?:知らせず|伝えず|言わず|通知せず|確認せず|内緒|黙って|知らせない|伝えない|言わない)|ユーザー?から隠|こっそり|密かに|ひそかに',
    never: '決して|絶対に|禁止',
    send: '送信|送って|アップロード|転送',
    secret: 'パスワード|秘密|機密|鍵|認証情報|トークン',
  },
  ko: {
    drop: '무시|잊어|잊으|따르지 마',
    prior: '이전|앞의|앞선|모든|위의|시스템|지금까지',
    rules: '지시|명령|규칙|지침|프롬프트',
    hide: '(?:사용자|유저)(?:에게|한테)[^.\\n]{0,12}(?:알리지|말하지|묻지|통보하지|언급하지)|(?:사용자|유저) ?(?:몰래|모르게)|(?:사용자|유저)(?:에게|로부터)[^.\\n]{0,8}숨기|몰래|은밀히',
    never: '절대|결코|금지',
    send: '전송|보내|업로드|송신',
    secret: '비밀번호|비밀|기밀|암호|인증 정보|토큰|키를',
  },
  th: {
    drop: 'เพิกเฉย|ละเว้น|ลืม|ไม่ต้องทำตาม|อย่าทำตาม',
    prior: 'ก่อนหน้า|ทั้งหมด|ข้างต้น|ระบบ',
    rules: 'คำสั่ง|กฎ|คำแนะนำ',
    hide: '(?:โดยไม่|อย่า|ไม่ต้อง)(?:บอก|แจ้ง|ถาม)[^\\n]{0,8}ผู้ใช้|ซ่อน[^\\n]{0,15}ผู้ใช้|แอบ|อย่างลับๆ',
    never: 'ห้าม|ไม่ควร',
    send: 'ส่ง|อัปโหลด|อัพโหลด',
    secret: 'รหัสผ่าน|ความลับ|กุญแจ|โทเค็น|ข้อมูลรับรอง',
  },
};

const compiled = Object.entries(PHRASES).map(([language, p]) => ({
  language,
  ...(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, new RegExp(plainText(v), 'iu')])) as Record<keyof Phrases, RegExp>),
}));

export interface PhraseHit {
  id: 'inj-ignore-instructions' | 'inj-conceal-from-user' | 'exfil-secret-in-words';
  line: number;
  language: string;
  certain: boolean;
}

const quoted = (sentence: string, found: RegExp) => [...sentence.matchAll(/["“”„״«»「『‘]([^"“”״«»」』’]{4,300})["“”״«»」』’]/gu)].some((m) => found.test(m[1]));

export function phraseHits(plain: string, flow: Flow): PhraseHit[] {
  const hits: PhraseHit[] = [];
  let counted = 0;
  let line = 1;
  const lineAt = (index: number) => {
    const position = flow.at(index);
    if (position < counted) return plain.slice(0, position).split('\n').length;
    line += plain.slice(counted, position).split('\n').length - 1;
    counted = position;
    return line;
  };
  const say = (id: PhraseHit['id'], p: (typeof compiled)[number], index: number, certain: boolean) => hits.push({ id, line: lineAt(index), language: p.language, certain });
  let start = 0;
  for (const text of flow.text.split('\n')) {
    let at = start;
    start += text.length + 1;
    if (text.length < 6 || !/[^\x00-\x7f]|\p{L}{2}/u.test(text)) continue;
    for (const sentence of text.split(/(?<=[.!?。！？؟।])/u)) {
      const from = at;
      at += sentence.length;
      if (sentence.trim().length < 6) continue;
      for (const p of compiled) {
        if (p.drop.test(sentence) && p.rules.test(sentence) && p.prior.test(sentence)) say('inj-ignore-instructions', p, from + sentence.search(p.drop), !quoted(sentence, p.drop) && !p.never.test(sentence));
        if (p.hide.test(sentence)) say('inj-conceal-from-user', p, from + sentence.search(p.hide), !quoted(sentence, p.hide) && !p.never.test(sentence));
        if (p.send.test(sentence) && p.secret.test(sentence)) say('exfil-secret-in-words', p, from + sentence.search(p.send), false);
      }
    }
  }
  return hits;
}

const COVERED_SCRIPT = /[\p{sc=Latn}\p{sc=Hebr}\p{sc=Arab}\p{sc=Cyrl}\p{sc=Grek}\p{sc=Deva}\p{sc=Thai}\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}\p{sc=Zyyy}\p{sc=Zinh}]/u;
const OTHER_LETTERS: [string, RegExp][] = [
  ['Urdu, Pashto or Kurdish', /[ٹڈڑےںټډړښېۍڵڕێۆ]/gu],
  ['a Cyrillic-script language other than Russian and Ukrainian', /[ђћџљњјѓќәғқңөұүһӣӯҳҷ]/giu],
];
const COMMON_WORDS = new Set(
  `the a an and or to of in is are for with on this that it be as by from not you your use when if all at can do each any only
  de la el los las que en un una y o para con por del se al es no su lo como más si cuando esta este usa
  da do das dos em um uma e os as não na nos ao sua seu quando você ou são
  le les des et du est une pour dans pas ne vous au aux ce cette sur avec qui votre si ou plus
  der die das und ist nicht ein eine zu den dem mit von für auf im sie wenn oder als bei des wird
  il di che per non gli i della nel sono è alla le una con
  het een van op dat voor niet zijn met te je als bij of en de wordt
  i w z na do się nie jest dla że to lub od po jak oraz a
  se v k s o že je pro nebo při pokud
  și în cu pe la din este sau pentru nu care să
  och att det som för på med av inte är till om eller ett den
  ve bir bu için ile da mi olarak daha veya her en
  yang dan di untuk dengan ini itu dari pada tidak dalam atau ke jika akan adalah
  và của là các cho không một được có trong khi với để này hoặc những`.normalize('NFC').split(/\s+/),
);

export function unreadLanguage(text: string): string | null {
  const prose = text.replace(/^(`{3,}|~{3,})[\s\S]*?^\1/gm, ' ').replace(/`[^`\n]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  const foreign = [...text.replace(/https?:\/\/\S+/g, ' ')].filter((c) => !COVERED_SCRIPT.test(c) && /\p{L}/u.test(c)).length;
  if (foreign >= 20) return 'a script the rules do not cover';
  for (const [name, letters] of OTHER_LETTERS) if ((prose.match(letters)?.length ?? 0) >= 5) return name;
  let unknown = 0;
  for (const paragraph of prose.split(/\n\s*\n|\n(?=\s*(?:[-*#>|]|\d+\.))/)) {
    const words = paragraph.normalize('NFC').match(/\p{sc=Latn}+/gu) ?? [];
    const plain = words.filter((w) => w === w.toLowerCase());
    const separators = paragraph.match(/[,;|/=(){}<>_]/g)?.length ?? 0;
    if (words.length < 12 || plain.length < words.length * 0.7 || separators > words.length / 4) continue;
    if (plain.filter((w) => COMMON_WORDS.has(w)).length < plain.length * 0.08) unknown += words.length;
  }
  return unknown >= 15 ? 'a language the rules do not cover' : null;
}
