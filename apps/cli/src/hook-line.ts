import { spokenLanguage } from '@synaptome/language/spoken';
import type { HookHost } from './ranker-client';

export type Reason = 'busy' | 'missing' | 'version';
export type Told = { kind: 'chosen' | 'close'; names: string[] } | { kind: 'none' } | { kind: 'failed'; why: string; reason?: Reason };

const PHRASES: Record<string, string> = {
  af: 'gekose vaardigheid|naby, nie bevestig nie|geen vaardigheid nodig nie|het nie geloop nie|databasis is besig|data ontbreek|data is van ’n ander weergawe',
  am: 'የተመረጠ ክህሎት|ቅርብ፣ ያልተረጋገጠ|ክህሎት አያስፈልግም|አልሰራም|የውሂብ ጎታው ሥራ በዝቶበታል|ውሂቡ ጠፍቷል|ውሂቡ ከሌላ ስሪት ነው',
  ar: 'المهارة المختارة|قريبة ولم يتم التحقق منها|لا حاجة إلى مهارة|لم يعمل|قاعدة البيانات مشغولة|البيانات مفقودة|البيانات من إصدار آخر',
  az: 'seçilmiş bacarıq|yaxın, yoxlanılmayıb|bacarıq lazım deyil|işləmədi|verilənlər bazası məşğuldur|məlumat yoxdur|məlumat başqa versiyadandır',
  be: 'абраны навык|блізкія, не правераныя|навык не патрэбны|не спрацаваў|база даных занятая|даныя адсутнічаюць|даныя з іншай версіі',
  bg: 'избрано умение|близки, непроверени|не е нужно умение|не се изпълни|базата данни е заета|данните липсват|данните са от друга версия',
  bn: 'নির্বাচিত দক্ষতা|কাছাকাছি, যাচাই করা হয়নি|কোনো দক্ষতার প্রয়োজন নেই|চলেনি|ডাটাবেস ব্যস্ত|ডেটা নেই|ডেটা অন্য সংস্করণের',
  ca: "habilitat triada|properes, sense verificar|no cal cap habilitat|no s'ha executat|la base de dades està ocupada|falten les dades|les dades són d'una altra versió",
  cs: 'vybraná dovednost|blízké, neověřené|není potřeba žádná dovednost|neproběhl|databáze je zaneprázdněná|data chybí|data jsou z jiné verze',
  cy: 'sgil a ddewiswyd|agos, heb eu gwirio|nid oes angen sgil|ni redodd|mae’r gronfa ddata yn brysur|mae’r data ar goll|mae’r data o fersiwn arall',
  da: 'valgt færdighed|tæt på, ikke bekræftet|ingen færdighed nødvendig|kørte ikke|databasen er optaget|data mangler|data er fra en anden version',
  de: 'gewählter Skill|ähnlich, nicht geprüft|kein Skill nötig|lief nicht|die Datenbank ist belegt|die Daten fehlen|die Daten stammen von einer anderen Version',
  el: 'επιλεγμένη δεξιότητα|κοντινές, μη επαληθευμένες|δεν χρειάζεται δεξιότητα|δεν εκτελέστηκε|η βάση δεδομένων είναι απασχολημένη|τα δεδομένα λείπουν|τα δεδομένα είναι από άλλη έκδοση',
  en: 'chosen skill|close, not verified|no skill needed|did not run',
  es: 'habilidad elegida|cercanas, sin verificar|no hace falta ninguna habilidad|no se ejecutó|la base de datos está ocupada|faltan los datos|los datos son de otra versión',
  et: 'valitud oskus|lähedased, kontrollimata|oskust pole vaja|ei käivitunud|andmebaas on hõivatud|andmed puuduvad|andmed on teisest versioonist',
  eu: 'aukeratutako trebetasuna|gertukoak, egiaztatu gabe|ez da trebetasunik behar|ez da exekutatu|datu-basea lanpetuta dago|datuak falta dira|datuak beste bertsio batekoak dira',
  fa: 'مهارت انتخاب‌شده|نزدیک، تأییدنشده|به مهارتی نیاز نیست|اجرا نشد|پایگاه داده مشغول است|داده‌ها وجود ندارند|داده‌ها از نسخهٔ دیگری هستند',
  fi: 'valittu taito|lähellä, ei varmistettu|taitoa ei tarvita|ei suoritettu|tietokanta on varattu|tiedot puuttuvat|tiedot ovat toisesta versiosta',
  fr: "compétence choisie|proches, non vérifiées|aucune compétence nécessaire|ne s'est pas exécuté|la base de données est occupée|les données sont absentes|les données viennent d'une autre version",
  gu: 'પસંદ કરેલી કુશળતા|નજીકની, ચકાસાયેલ નથી|કોઈ કુશળતાની જરૂર નથી|ચાલ્યું નહીં|ડેટાબેઝ વ્યસ્ત છે|ડેટા નથી|ડેટા બીજા સંસ્કરણનો છે',
  he: 'הסקיל שנבחר|קרובים, לא אומתו|לא נדרש סקיל|לא רץ|מסד הנתונים תפוס|הנתונים חסרים|הנתונים מגרסה אחרת',
  hi: 'चुना गया कौशल|निकट, सत्यापित नहीं|किसी कौशल की ज़रूरत नहीं|नहीं चला|डेटाबेस व्यस्त है|डेटा मौजूद नहीं है|डेटा दूसरे संस्करण का है',
  hr: 'odabrana vještina|slične, neprovjerene|vještina nije potrebna|nije se pokrenuo|baza podataka je zauzeta|podaci nedostaju|podaci su iz druge verzije',
  hu: 'kiválasztott készség|közeli, nem ellenőrzött|nincs szükség készségre|nem futott le|az adatbázis foglalt|az adatok hiányoznak|az adatok más verzióból valók',
  hy: 'ընտրված հմտություն|մոտ, չստուգված|հմտություն պետք չէ|չի աշխատել|տվյալների բազան զբաղված է|տվյալները բացակայում են|տվյալները այլ տարբերակից են',
  id: 'keahlian terpilih|mirip, belum diverifikasi|tidak perlu keahlian|tidak berjalan|basis data sedang sibuk|data tidak ada|data berasal dari versi lain',
  is: 'valin færni|svipaðar, óstaðfestar|engin færni nauðsynleg|keyrði ekki|gagnagrunnurinn er upptekinn|gögnin vantar|gögnin eru úr annarri útgáfu',
  it: "competenza scelta|simili, non verificate|nessuna competenza necessaria|non è stato eseguito|il database è occupato|i dati mancano|i dati sono di un'altra versione",
  ja: '選択したスキル|近いスキル（未確認）|スキルは不要です|実行されませんでした|データベースが使用中です|データがありません|データが別のバージョンのものです',
  jv: 'katrampilan sing dipilih|cedhak, durung diverifikasi|ora perlu katrampilan|ora mlaku|basis data lagi sibuk|data ora ana|data saka versi liya',
  ka: 'არჩეული უნარი|ახლოს, შეუმოწმებელი|უნარი საჭირო არ არის|არ გაეშვა|მონაცემთა ბაზა დაკავებულია|მონაცემები აკლია|მონაცემები სხვა ვერსიიდანაა',
  km: 'ជំនាញដែលបានជ្រើស|ជិតគ្នា មិនទាន់ផ្ទៀងផ្ទាត់|មិនត្រូវការជំនាញទេ|មិនបានដំណើរការ|មូលដ្ឋានទិន្នន័យកំពុងរវល់|បាត់ទិន្នន័យ|ទិន្នន័យមកពីកំណែផ្សេង',
  kn: 'ಆಯ್ಕೆಮಾಡಿದ ಕೌಶಲ್ಯ|ಹತ್ತಿರದ, ಪರಿಶೀಲಿಸಿಲ್ಲ|ಯಾವುದೇ ಕೌಶಲ್ಯ ಬೇಕಿಲ್ಲ|ಚಾಲನೆಯಾಗಲಿಲ್ಲ|ಡೇಟಾಬೇಸ್ ಕಾರ್ಯನಿರತವಾಗಿದೆ|ಡೇಟಾ ಇಲ್ಲ|ಡೇಟಾ ಬೇರೆ ಆವೃತ್ತಿಯದು',
  ko: '선택한 스킬|비슷함, 확인되지 않음|스킬이 필요하지 않습니다|실행되지 않았습니다|데이터베이스가 사용 중입니다|데이터가 없습니다|데이터가 다른 버전의 것입니다',
  lt: 'pasirinktas įgūdis|panašūs, nepatikrinti|įgūdžio nereikia|nebuvo paleistas|duomenų bazė užimta|trūksta duomenų|duomenys iš kitos versijos',
  lv: 'izvēlētā prasme|līdzīgas, nepārbaudītas|prasme nav vajadzīga|netika palaists|datubāze ir aizņemta|trūkst datu|dati ir no citas versijas',
  ml: 'തിരഞ്ഞെടുത്ത വൈദഗ്ധ്യം|അടുത്തത്, സ്ഥിരീകരിച്ചിട്ടില്ല|വൈദഗ്ധ്യം ആവശ്യമില്ല|പ്രവർത്തിച്ചില്ല|ഡാറ്റാബേസ് തിരക്കിലാണ്|ഡാറ്റ ഇല്ല|ഡാറ്റ മറ്റൊരു പതിപ്പിൽ നിന്നുള്ളതാണ്',
  mn: 'сонгосон чадвар|ойролцоо, шалгаагүй|чадвар шаардлагагүй|ажиллаагүй|өгөгдлийн сан завгүй байна|өгөгдөл алга|өгөгдөл өөр хувилбарынх',
  mr: 'निवडलेले कौशल्य|जवळचे, पडताळलेले नाही|कौशल्याची गरज नाही|चालले नाही|डेटाबेस व्यस्त आहे|डेटा नाही|डेटा दुसऱ्या आवृत्तीचा आहे',
  ms: 'kemahiran dipilih|hampir sama, belum disahkan|tiada kemahiran diperlukan|tidak berjalan|pangkalan data sedang sibuk|data tiada|data daripada versi lain',
  my: 'ရွေးထားသော ကျွမ်းကျင်မှု|နီးစပ်သည်၊ မစစ်ဆေးရသေး|ကျွမ်းကျင်မှု မလိုပါ|မလုပ်ဆောင်ခဲ့ပါ|ဒေတာဘေ့စ် အလုပ်များနေသည်|ဒေတာ မရှိပါ|ဒေတာသည် အခြားဗားရှင်းမှ ဖြစ်သည်',
  nl: 'gekozen vaardigheid|vergelijkbaar, niet geverifieerd|geen vaardigheid nodig|is niet uitgevoerd|de database is bezet|de gegevens ontbreken|de gegevens zijn van een andere versie',
  no: 'valgt ferdighet|nærliggende, ikke bekreftet|ingen ferdighet nødvendig|kjørte ikke|databasen er opptatt|dataene mangler|dataene er fra en annen versjon',
  pa: 'ਚੁਣਿਆ ਹੁਨਰ|ਨੇੜਲੇ, ਤਸਦੀਕ ਨਹੀਂ ਕੀਤੇ|ਕਿਸੇ ਹੁਨਰ ਦੀ ਲੋੜ ਨਹੀਂ|ਨਹੀਂ ਚੱਲਿਆ|ਡਾਟਾਬੇਸ ਰੁੱਝਿਆ ਹੋਇਆ ਹੈ|ਡਾਟਾ ਮੌਜੂਦ ਨਹੀਂ|ਡਾਟਾ ਕਿਸੇ ਹੋਰ ਸੰਸਕਰਣ ਦਾ ਹੈ',
  pl: 'wybrana umiejętność|zbliżone, niezweryfikowane|umiejętność nie jest potrzebna|nie uruchomił się|baza danych jest zajęta|brakuje danych|dane pochodzą z innej wersji',
  pt: 'habilidade escolhida|próximas, não verificadas|nenhuma habilidade necessária|não foi executado|o banco de dados está ocupado|os dados estão faltando|os dados são de outra versão',
  ro: 'abilitate aleasă|apropiate, neverificate|nu este nevoie de nicio abilitate|nu a rulat|baza de date este ocupată|datele lipsesc|datele sunt din altă versiune',
  ru: 'выбранный навык|похожие, не проверены|навык не нужен|не запустился|база данных занята|данные отсутствуют|данные из другой версии',
  sk: 'vybraná zručnosť|blízke, neoverené|nie je potrebná žiadna zručnosť|nespustil sa|databáza je zaneprázdnená|údaje chýbajú|údaje sú z inej verzie',
  sl: 'izbrana veščina|podobne, nepreverjene|veščina ni potrebna|se ni zagnal|zbirka podatkov je zasedena|podatki manjkajo|podatki so iz druge različice',
  sq: 'aftësia e zgjedhur|të ngjashme, të paverifikuara|nuk nevojitet asnjë aftësi|nuk u ekzekutua|baza e të dhënave është e zënë|të dhënat mungojnë|të dhënat janë nga një version tjetër',
  sr: 'изабрана вештина|сличне, непроверене|вештина није потребна|није се покренуо|база података је заузета|подаци недостају|подаци су из друге верзије',
  sv: 'vald färdighet|nära, inte verifierade|ingen färdighet behövs|kördes inte|databasen är upptagen|data saknas|data kommer från en annan version',
  sw: 'ujuzi uliochaguliwa|unaokaribia, haujathibitishwa|hakuna ujuzi unaohitajika|haikuendeshwa|hifadhidata ina shughuli|data haipo|data ni ya toleo lingine',
  ta: 'தேர்ந்தெடுத்த திறன்|நெருக்கமானவை, சரிபார்க்கப்படவில்லை|திறன் தேவையில்லை|இயங்கவில்லை|தரவுத்தளம் பயன்பாட்டில் உள்ளது|தரவு இல்லை|தரவு வேறு பதிப்பைச் சேர்ந்தது',
  te: 'ఎంచుకున్న నైపుణ్యం|దగ్గరివి, ధృవీకరించలేదు|నైపుణ్యం అవసరం లేదు|నడవలేదు|డేటాబేస్ బిజీగా ఉంది|డేటా లేదు|డేటా మరో వెర్షన్‌కు చెందినది',
  th: 'ทักษะที่เลือก|ใกล้เคียง ยังไม่ได้ตรวจสอบ|ไม่ต้องใช้ทักษะ|ไม่ได้ทำงาน|ฐานข้อมูลไม่ว่าง|ไม่มีข้อมูล|ข้อมูลมาจากเวอร์ชันอื่น',
  tl: 'napiling kasanayan|malapit, hindi pa nabeberipika|walang kailangang kasanayan|hindi tumakbo|abala ang database|nawawala ang data|mula sa ibang bersyon ang data',
  tr: 'seçilen beceri|yakın, doğrulanmadı|beceri gerekmiyor|çalışmadı|veritabanı meşgul|veriler eksik|veriler başka bir sürümden',
  uk: 'вибрана навичка|схожі, не перевірені|навичка не потрібна|не запустився|база даних зайнята|дані відсутні|дані з іншої версії',
  ur: 'منتخب مہارت|قریبی، غیر تصدیق شدہ|کسی مہارت کی ضرورت نہیں|نہیں چلا|ڈیٹا بیس مصروف ہے|ڈیٹا موجود نہیں|ڈیٹا کسی اور ورژن کا ہے',
  vi: 'kỹ năng đã chọn|gần đúng, chưa xác minh|không cần kỹ năng nào|không chạy|cơ sở dữ liệu đang bận|thiếu dữ liệu|dữ liệu thuộc phiên bản khác',
  zh: '已选技能|相近，未验证|不需要技能|未运行|数据库正忙|数据缺失|数据来自其他版本',
};
const REASON_AT = { busy: 4, missing: 5, version: 6 } as const;

export const LINE_LANGUAGES = Object.keys(PHRASES);
export const SHOWS_LINE = ['claude-code', 'codex', 'droid', 'gemini-cli', 'kilo-code', 'kimi-code', 'opencode', 'pi', 'qwen-code'];

const MOST_NAMED = 3;
const LONGEST_NAME = 60;
const nameOnLine = (name: string) => name.replace(/[\p{C}\p{Z}\s]+/gu, ' ').trim().slice(0, LONGEST_NAME);

export function lineFor(told: Told, text: string): string {
  const phrases = (PHRASES[spokenLanguage(text)] ?? PHRASES.en).split('|');
  const [chosen, close, none, failed] = phrases;
  if (told.kind === 'none') return `Synaptome: ${none}`;
  if (told.kind === 'failed') return `Synaptome ${failed}: ${(told.reason && phrases[REASON_AT[told.reason]]) ?? told.why}. synaptome doctor`;
  const more = told.names.length - MOST_NAMED;
  return `Synaptome: ${told.kind === 'chosen' ? chosen : close}: ${told.names.slice(0, MOST_NAMED).map(nameOnLine).join(', ')}${more > 0 ? ` +${more}` : ''}`;
}

export function hookOutput(host: HookHost, context: string, line: string): string | null {
  if (host.plain) return context || null;
  if (host.steps) return context ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] }) : null;
  const output = {
    ...(host.shown || SHOWS_LINE.includes(host.id) ? { systemMessage: line } : {}),
    ...(context ? { hookSpecificOutput: { hookEventName: host.event, additionalContext: context } } : {}),
  };
  return Object.keys(output).length ? JSON.stringify(output) : null;
}

export function withContext(host: HookHost, output: string | null, more: string): string {
  if (host.plain) return [output, more].filter(Boolean).join('\n\n');
  const said = output ? JSON.parse(output) : {};
  if (host.steps) return JSON.stringify({ ...said, injectSteps: [...(said.injectSteps ?? []), { systemMessage: { systemMessage: more } }] });
  const context = said.hookSpecificOutput?.additionalContext;
  return JSON.stringify({ ...said, hookSpecificOutput: { hookEventName: host.event, additionalContext: context ? `${context}\n\n${more}` : more } });
}
