import { expect, it } from 'vitest';
import { estimateTokens } from '../src/index';

const COUNTED: [string, number, string][] = [
  ['English', 18, 'Please check why the test fails on the build server and correct the code that causes it.'],
  ['Hebrew', 27, 'בדוק בבקשה למה הבדיקה נכשלת בשרת הבנייה ותקן את הקוד שגורם לזה.'],
  ['Arabic', 24, 'من فضلك تحقق من سبب فشل الاختبار على خادم البناء وأصلح الكود الذي يسببه.'],
  ['Russian', 26, 'Пожалуйста, проверь, почему тест падает на сервере сборки, и исправь код, который это вызывает.'],
  ['Greek', 33, 'Έλεγξε σε παρακαλώ γιατί αποτυγχάνει η δοκιμή στον διακομιστή και διόρθωσε τον κώδικα.'],
  ['Hindi', 27, 'कृपया जाँचें कि बिल्ड सर्वर पर परीक्षण क्यों विफल होता है और कोड को ठीक करें।'],
  ['Thai', 30, 'กรุณาตรวจสอบว่าทำไมการทดสอบล้มเหลวบนเซิร์ฟเวอร์และแก้ไขโค้ด'],
  ['Chinese', 19, '请检查为什么测试在构建服务器上失败,并修正导致问题的代码。'],
  ['Japanese', 26, 'ビルドサーバーでテストが失敗する理由を調べて、原因のコードを直してください。'],
  ['Korean', 21, '빌드 서버에서 테스트가 실패하는 이유를 확인하고 원인이 되는 코드를 고쳐 주세요.'],
  ['Amharic', 91, 'እባክህ ፈተናው በአገልጋዩ ላይ ለምን እንደሚወድቅ ፈትሽ እና ኮዱን አስተካክል።'],
  ['Burmese', 40, 'ဆာဗာပေါ်တွင် စမ်းသပ်မှု ဘာကြောင့် မအောင်မြင်သည်ကို စစ်ဆေးပြီး ကုဒ်ကို ပြင်ပါ။'],
  ['Khmer', 47, 'សូមពិនិត្យមើលថាហេតុអ្វីបានជាការសាកល្បងបរាជ័យនៅលើម៉ាស៊ីនមេ ហើយកែកូដ។'],
  ['Vietnamese', 23, 'Hãy kiểm tra vì sao bài kiểm thử thất bại trên máy chủ và sửa đoạn mã gây ra lỗi.'],
  ['Turkish', 22, 'Lütfen testin derleme sunucusunda neden başarısız olduğunu kontrol et ve kodu düzelt.'],
];

it.each(COUNTED)('the estimate for %s is near what a tokenizer counts', (_, counted, text) => {
  expect(estimateTokens(text)).toBeGreaterThanOrEqual(counted * 0.75);
  expect(estimateTokens(text)).toBeLessThanOrEqual(counted * 1.65);
});
