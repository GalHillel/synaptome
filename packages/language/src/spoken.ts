const BY_LETTERS: [language: string, letters: RegExp][] = [
  ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ['ko', /\p{Script=Hangul}/u],
  ['zh', /\p{Script=Han}/u],
  ['he', /\p{Script=Hebrew}/u],
  ['ur', /[ٹڈڑںےہھ]/],
  ['fa', /[پچژگکی]/],
  ['ar', /\p{Script=Arabic}/u],
  ['mr', /ळ|(?<!\p{L})(?:आहेत?|मला|काय|मी|आणि|माझ\p{L}*|करा|सांगा|कसे|कधी|दाखवा|होते?|नाही)(?![\p{L}\p{M}])/u],
  ['hi', /\p{Script=Devanagari}/u],
  ['be', /ў|(?<!\p{L})(?:і|што|як|ці|мне|калі)(?!\p{L}).*[ыэ]|[ыэ].*(?<!\p{L})(?:і|што|ці|калі)(?!\p{L})/iu],
  ['uk', /[іїєґ]/i],
  ['mn', /[өү]/i],
  ['sr', /[јљњђћџ]/i],
  ['bg', /ъ(?![еёюя])|^(?!.*[ыэё]).*(?<!\p{L})(?:какво|кажи|моля|това|тази|този|тези|ще|че|се|са|си|ми|е|със|колко|кога|утре|днес)(?!\p{L})/isu],
  ['ru', /\p{Script=Cyrillic}/u],
  ['el', /\p{Script=Greek}/u],
  ['hy', /\p{Script=Armenian}/u],
  ['ka', /\p{Script=Georgian}/u],
  ['am', /\p{Script=Ethiopic}/u],
  ['bn', /\p{Script=Bengali}/u],
  ['pa', /\p{Script=Gurmukhi}/u],
  ['gu', /\p{Script=Gujarati}/u],
  ['ta', /\p{Script=Tamil}/u],
  ['te', /\p{Script=Telugu}/u],
  ['kn', /\p{Script=Kannada}/u],
  ['ml', /\p{Script=Malayalam}/u],
  ['th', /\p{Script=Thai}/u],
  ['km', /\p{Script=Khmer}/u],
  ['my', /\p{Script=Myanmar}/u],
];

const LATIN: [language: string, letters: string, words: string][] = [
  ['en', '', 'the a an to of and is are for with this that my your it its in at by from as be we you i our not when what how do does can please me show tell add fix make use run all if on new'],
  ['es', 'ñ¿¡', 'el la los las del por para con una un que y es en su como pero más de se lo mi me qué cuál cómo está hay hoy mañana hola quiero puedes dime pon favor añade arregla esta este'],
  ['pt', 'ãõ', 'o os as um uma do da dos das no na nos nas por para com que e é em seu meu minha não mais ao qual como está há hoje amanhã quero você me diga favor adicione corrija isso este'],
  ['ca', 'ŀ', "el la els les un una i de del dels per amb que és en seu meu meva com més no quin quina avui demà vull si us plau hi ha al als posa'm digues aquest aquesta què"],
  ['fr', 'œ', 'le la les un une des du de et est en pour avec que qui dans sur ce cette mon ma mes au aux je tu il vous nous pas plus quel quelle comment moi demain plaît y a ajoute corrige'],
  ['it', '', 'il lo la gli le un una di del della dei che e è per con non sono come mi mio mia nel nella al alla ho qual quale cosa oggi domani voglio puoi dimmi favore questo questa più'],
  ['ro', 'țșăţş', 'și si un o de la cu pe pentru care este e în din nu mai ce cum sunt mi îmi meu mea să te rog azi mâine vreau când unde ai'],
  ['de', 'ß', 'der die das den dem ein eine einen und ist nicht für mit auf im zu zum zur von ich du mir mich wie was bitte heute morgen kannst wir es sind mein meine wann füge diese'],
  ['nl', '', 'de het een van en is ik je mij me mijn voor met op niet dat dit te in aan er zijn wat hoe wil kun kan alsjeblieft vandaag morgen naar bij om deze graag'],
  ['af', '', "die 'n n ek jy my vir met op nie van en is wat hoe asseblief kan gee vandag môre hierdie het wees daar sê in om speel moet oor jou"],
  ['sv', '', 'och att det är en ett på för med av i som inte den jag du mig min mitt hur vad kan har till om idag imorgon snälla vill när från'],
  ['da', '', 'og at det er en et på for med af i som ikke den jeg du mig min mit hvordan hvad kan har til om idag morgen venligst vil hvornår fra der hvad'],
  ['no', '', 'og at det er en et på for med av i som ikke den jeg du meg min mitt hvordan hva kan har til om dag morgen vennligst vil når fra å hvor'],
  ['is', 'ðþ', 'og að er í á ekki sem um með mér ég það þú hvað hvernig vinsamlegast dag morgun'],
  ['fi', '', 'ja on ei että se mitä miten minun minulle tämä kun voit ole olen kuinka tänään huomenna laita kerro soita missä milloin mikä onko tai pois päälle'],
  ['et', '', 'ja on ei et see mis kuidas minu mulle kui sa ma palun täna homme kas ole pane ütle mängi millal kus või'],
  ['hu', 'őű', 'a az egy és is nem hogy van mi meg ez ezt el ha kérlek holnap ma mennyi mikor milyen nekem hogyan ki be le mit'],
  ['pl', 'łżźśćńąę', 'i w na z się nie do jest to że jak co mi o dla proszę dziś jutro mój moje czy ile jaki jaka po od'],
  ['cs', 'řěů', 'a v na se je to že jak co mi o pro prosím dnes zítra můj moje kolik jaký jaké do z s ne nebo kdy kde'],
  ['sk', 'ľĺŕ', 'a v na sa je to že ako čo mi o pre prosím dnes zajtra môj moje koľko aký do z s nie alebo kedy kde'],
  ['sl', '', 'in v na se je to da kako kaj mi o za prosim danes jutri moj moje koliko kakšno do z s ne ali kdaj kje ki lahko mojo'],
  ['hr', 'đ', 'i u na se je to da kako što mi o za molim danas sutra moj moje koliko kakvo do s ne ili kada gdje li mogu'],
  ['lt', 'ėįųūąę', 'ir yra kad kaip kas man apie prašau šiandien rytoj mano kiek ar ne su iš į kur kada'],
  ['lv', 'ēīūķļņģ', 'un ir ka kā kas man par lūdzu šodien rīt mans cik vai ne ar no uz kur kad'],
  ['sq', 'ë', 'dhe është një të në për me që si çfarë më nuk ju lutem sot nesër i e a nga sa kur'],
  ['tr', 'ğış', 'bir ve bu için ile ne nasıl bana benim var mı mi mu değil lütfen bugün yarın kaç nedir da de daha en'],
  ['az', 'ə', 'bir və bu üçün ilə nə necə mənə mənim var deyil zəhmət sabah neçə'],
  ['vi', 'ăơưđạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ', 'và của cho không là tôi có một này trong những được với ngày hôm nay hãy'],
  ['id', '', 'yang dan di untuk tolong saya bisa tidak apa dengan dari ini kapan bagaimana besok jam apakah hari berapa buat putar beri tahu adalah ada karena ke itu'],
  ['ms', '', 'yang dan di untuk sila saya boleh tidak apa dengan dari ini bila bagaimana esok pukul adakah hari berapa beritahu ialah tolong mainkan ke itu ada awak'],
  ['jv', '', 'aku sing karo ing kanggo apa saka iki tulung sesuk dina jam ana opo piye wis ora lan nang njaluk wayah kang iku neng'],
  ['tl', '', 'ang ng sa mga na ay ko mo ba ako ito para kung paano ano anong ngayon bukas ni at hindi may akin aking iyong'],
  ['sw', '', 'ya na wa kwa ni tafadhali gani za la yangu nini je hii leo kesho katika cha vya nipe cheza weka saa kutoka niambie'],
  ['cy', 'ŵŷ', "yr yn y i ar oes beth gyda fy os gwelwch ydy yw am o sut mae dw heddiw yfory ei wrth 'r a chi gan"],
  ['eu', '', 'eta da ez bat dut nire zer nola mesedez gaur bihar du dago zen dira ditu egin jarri'],
];
export const SPOKEN_LANGUAGES = [...BY_LETTERS, ...LATIN].map(([language]) => language);

const TELLING = LATIN.map(([language, letters, words]) => ({ language, letters: new Set(letters), words: new Set(words.split(' ')) }));
const LETTER_WEIGHT = 2;
const WORDS = /(?:'|(?<![\p{L}\p{M}\p{N}_]))[\p{L}\p{M}]+(?![\p{L}\p{M}\p{N}_])/gu;

export function spokenLanguage(text: string): string {
  const script = BY_LETTERS.find(([, letters]) => letters.test(text));
  if (script) return script[0];
  const lower = text.toLowerCase();
  const words = lower.match(WORDS) ?? [];
  const present = new Set(lower);
  let best = { language: 'en', score: 0 };
  for (const { language, letters, words: known } of TELLING) {
    const score = words.filter((word) => known.has(word)).length + LETTER_WEIGHT * [...letters].filter((letter) => present.has(letter)).length;
    if (score > best.score) best = { language, score };
  }
  return best.language;
}
