import { describe, expect, it } from 'vitest';
import { SPOKEN_LANGUAGES, spokenLanguage } from '../src/spoken';

const REQUESTS: Record<string, string> = {
  af: 'Skryf asseblief ’n toets vir hierdie funksie en sê vir my wat nie werk nie',
  am: 'ለዚህ ተግባር ሙከራ ጻፍ',
  ar: 'اكتب اختبارا لهذه الدالة',
  az: 'Bu funksiya üçün test yaz və mənə nə səhv olduğunu de',
  be: 'Напішы тэст для гэтай функцыі і скажы, што не працуе ў ёй',
  bg: 'Напиши тест за тази функция и кажи какво не работи в нея',
  bn: 'এই ফাংশনের জন্য একটি পরীক্ষা লেখো',
  ca: "Escriu una prova per a aquesta funció i digues-me què no funciona amb els fitxers",
  cs: 'Napiš prosím test pro tuto funkci a řekni mi, co nefunguje',
  cy: 'Mae angen prawf ar gyfer y ffwythiant hwn, beth sydd o le ar yr un presennol',
  da: 'Skriv en test til funktionen og sig hvad der ikke virker i den',
  de: 'Schreib einen Test für diese Funktion und sag mir, was nicht geht',
  el: 'Γράψε ένα τεστ για αυτή τη συνάρτηση',
  en: 'Write a test for this function and tell me what does not work',
  es: 'Escribe una prueba para esta función y dime qué es lo que no funciona',
  et: 'Kirjuta palun test ja ütle mulle, mis selles ei ole korras',
  eu: 'Idatzi proba bat funtzio honentzat eta esan zer ez den ondo, mesedez',
  fa: 'برای این تابع یک آزمون بنویس و بگو چه چیزی کار نمی‌کند',
  fi: 'Kirjoita testi ja kerro minulle, mitä siinä ei ole kunnossa',
  fr: 'Écris un test pour cette fonction et dis-moi ce qui ne marche pas',
  gu: 'આ ફંક્શન માટે એક પરીક્ષણ લખો',
  he: 'כתוב בדיקה ל-function הזאת ב-TypeScript ותגיד מה לא עובד',
  hi: 'इस फ़ंक्शन के लिए एक परीक्षण लिखो',
  hr: 'Napiši test za ovu funkciju i reci mi što ne radi kako treba, molim',
  hu: 'Írj egy tesztet ehhez a függvényhez, és mondd meg, mi nem működik',
  hy: 'Գրիր թեստ այս ֆունկցիայի համար',
  id: 'Tolong buat tes untuk fungsi ini dan beri tahu saya apa yang tidak berjalan',
  is: 'Skrifaðu próf fyrir þetta fall og segðu mér hvað virkar ekki',
  it: 'Scrivi un test per questa funzione e dimmi che cosa non va',
  ja: 'この関数のテストを書いてください',
  jv: 'Tulung gawe tes kanggo fungsi iki lan kandhani aku apa sing ora mlaku',
  ka: 'დაწერე ტესტი ამ ფუნქციისთვის',
  km: 'សរសេរតេស្តសម្រាប់មុខងារនេះ',
  kn: 'ಈ ಕಾರ್ಯಕ್ಕೆ ಪರೀಕ್ಷೆ ಬರೆಯಿರಿ',
  ko: '이 함수에 대한 테스트를 작성해 주세요',
  lt: 'Parašyk testą šiai funkcijai ir pasakyk, kas neveikia',
  lv: 'Uzraksti testu šai funkcijai un pasaki, kas nestrādā',
  ml: 'ഈ ഫംഗ്ഷന് ഒരു പരീക്ഷ എഴുതുക',
  mn: 'Энэ функцэд тест бичээд юу ажиллахгүй байгааг хэлж өгөөч',
  mr: 'या फंक्शनसाठी चाचणी लिहा आणि मला सांगा काय चालत नाही',
  ms: 'Sila tulis ujian untuk fungsi ini dan beritahu saya apa yang tidak boleh berjalan',
  my: 'ဤလုပ်ဆောင်ချက်အတွက် စမ်းသပ်မှုရေးပါ',
  nl: 'Schrijf een test voor deze functie en vertel me wat er niet werkt',
  no: 'Skriv en test til funksjonen og si meg hva som ikke virker i den',
  pa: 'ਇਸ ਫੰਕਸ਼ਨ ਲਈ ਇੱਕ ਟੈਸਟ ਲਿਖੋ',
  pl: 'Napisz test dla tej funkcji i powiedz mi, co się nie zgadza',
  pt: 'Escreve um teste para esta função e me diga o que não funciona',
  ro: 'Scrie un test pentru această funcție și spune-mi ce nu merge',
  ru: 'Напиши тест для этой функции и скажи, что не работает',
  sk: 'Napíš prosím test pre túto funkciu a povedz mi, čo sa nedarí a kedy',
  sl: 'Prosim napiši test za to funkcijo in povej, kaj ne deluje ali kje',
  sq: 'Shkruaj një test për këtë funksion dhe më thuaj çfarë nuk punon',
  sr: 'Напиши тест за ову функцију и реци ми шта није у реду са њом',
  sv: 'Skriv ett test för funktionen och säg vad som inte fungerar i den',
  sw: 'Tafadhali andika jaribio la kazi hii na niambie nini haifanyi kazi',
  ta: 'இந்தச் செயல்பாட்டிற்கு ஒரு சோதனை எழுதுங்கள்',
  te: 'ఈ ఫంక్షన్ కోసం ఒక పరీక్ష రాయండి',
  th: 'เขียนการทดสอบสำหรับฟังก์ชันนี้',
  tl: 'Sumulat ng test para sa function na ito at sabihin sa akin kung ano ang hindi gumagana',
  tr: 'Bu işlev için bir test yaz ve bana neyin çalışmadığını söyle',
  uk: 'Напиши тест для цієї функції і скажи, що не працює',
  ur: 'اس فنکشن کے لیے ایک ٹیسٹ لکھیں',
  vi: 'Viết một bài kiểm tra cho hàm này và cho tôi biết cái gì không chạy',
  zh: '为这个函数写一个测试',
};

describe('the language a request is written in', () => {
  it('has an example of every language it can name', () => {
    expect(Object.keys(REQUESTS).sort()).toEqual([...SPOKEN_LANGUAGES].sort());
  });

  it.each(Object.entries(REQUESTS))('recognises %s', (language, request) => {
    expect(spokenLanguage(request)).toBe(language);
  });

  it('is the one around the code and the product names, and English when nothing tells', () => {
    expect(spokenLanguage('תקן את src/index.ts כדי ש-npm run build יעבור')).toBe('he');
    expect(spokenLanguage('Corrige el test que falla en src/index.ts')).toBe('es');
    for (const nothing of ['', '42', 'npm run build', 'src/index.ts', '🙂', 'thanks [m1x1z]', 'fix z3 and a_o_z']) expect(spokenLanguage(nothing), nothing).toBe('en');
  });
});
