# Real-time Tilmoch — Telegram tarjimon bot

O‘zbekcha yozib, istalgan chatda kerakli tilga tarjima qilib yuboradigan
shaxsiy Telegram bot. **Telegram Serverless** ustida ishlaydi — server kerak emas.

## Imkoniyatlar

- **Inline tarjima** — istalgan chatda `@bot en salom, qalaysan?`
  - til kodisiz yozilsa — sevimli tillardagi tarjimalar ro‘yxati, keragini tanlaysiz
  - yozish paytida maslahatlar (`@bot e` → 🇬🇧 en · 🇪🇸 es)
  - debounce: yozish tugagach so‘rov ketadi
- **83 ta tayyor til** + istalgan 2 harfli ISO kod, **dialektlar** (`/dialect`)
- **Maxsus komandalar**: `fix` (imloni tuzatish), `rasmiy` (rasmiy uslub)
- **Kelgan xabarlarni tushunish** — botga forward qiling: matn, 🎙 ovoz, 📹 dumaloq video, 🖼 rasm (STT/OCR + tarjima)
- **Ovozli xabar (TTS)** — `@bot say en salom`, `/say`, 🔊 tugmasi
  - 30 ta ovoz (`/voice`), 12 ta personaj (`/persona`, yoki `say qaroqchi en …`)
  - o‘zbekcha matn (300 belgigacha) — **Gapiring** ovozi, o‘z serverimizda (`tts.kamgapir.uz`), limitsiz
  - qolgani — Gemini TTS modellari navbat bilan, limit tugasa — bepul Google ovozi
  - ovozlar keshlanadi, har bir ovoz ostida model nomi
- **Emojilar o‘zgarmaydi** — tarjimada himoyalanadi
- **Savol-javob** — `/ask`, suhbat rejimi (`/chat`), inline `@bot ask …`; javob jonli yoziladi (draft), ⏹ bilan to‘xtatiladi
- **Guest mode** — istalgan chatda xabarga javob qilib `@bot` yozing, bot o‘sha xabarga javob beradi (faqat egasi va ruxsat berilganlar)
- **Har kim o‘z kaliti bilan** — har bir foydalanuvchi `/key` bilan o‘z Gemini kalitini qo‘yadi va o‘z limitini sarflaydi; kalitsiz — faqat bepul Google tarjima va ovoz
- **Ruxsatlar** — `/users`: so‘rovlar, ruxsat berish/olish, ochiq rejim

## Komandalar

| Komanda | Vazifa |
|---|---|
| `/help` | qo‘llanma |
| `/lang en` · `/fav en ru tr` · `/langs` | standart til, sevimli tillar, ro‘yxat |
| `/dialect en` | dialekt (American, British, …) |
| `/voice` · `/persona` | ovoz va personaj |
| `/uzovoz` | o‘zbekcha ovoz (Gapiring): ayol/erkak, ohang, uslub, jonlilik |
| `/say en matn` | tarjima qilib ovozli xabar |
| `/ask savol` · `/chat` · `/new` · `/stop` | savol-javob, suhbat rejimi |
| `/key <kalit>` · `/delkey` | o‘z Gemini kalitingiz (har kim o‘zinikini) |
| `/limits` · `/status` | o‘z TTS limitlaringiz, joriy holat |
| `/model` · `/engine` | (egasi) Gemini modeli; matn dvijoki: ChatGPT yoki API kalit |
| `/ttskey <kalit>` | (egasi) o‘zbekcha ovoz serveri (gapir) kaliti; `/ttskey off` |
| `/users` · `/allow <id>` · `/deny <id>` | (egasi) foydalanuvchilar |

## Ishga tushirish

### Minimal (server kerak emas, ~10 daqiqa)

1. @BotFather: bot yarating, **Serverless**ni yoqing, `/setinline` bilan inline rejimni yoqing.
2. Loyiha:
   ```bash
   npm install
   npx tgcloud login     # BotFather → Serverless → CLI Access → Access token
   npx tgcloud push      # deploy
   npx tgcloud migrate   # bazani yaratish
   ```
3. Botga `/start` — birinchi yozgan odam egasi bo‘ladi. Shu paytda bot o‘zi "/" menyusini va guest mode’ni yoqadi.
4. Botga `/key <Gemini API kaliti>` ([AI Studio](https://aistudio.google.com) → Get API key, bepul).

### Boshqalar foydalanishi

Boshqa odam o‘rnatishi shart emas: botga `/start` yozadi, egasi `/allow` qiladi (yoki `/users` → ochiq rejim),
keyin u **o‘z** Gemini kalitini `/key` bilan qo‘yadi — egasining limiti sarflanmaydi.
Kalit bot bazasida saqlanadi va egasi uni ko‘ra oladi; kalitni AI Studio’da "Gemini API only" bilan cheklash tavsiya qilinadi.

### Ixtiyoriy (faqat egasi uchun, o‘z serveri kerak)

- **ChatGPT** — `gpt-bridge` serveri (`gpt_url`, `gpt_token` sozlamalari), `/engine` bilan yoqiladi; ishlamasa Gemini javob beradi
- **O‘zbekcha ovoz (Gapiring)** — `/ttskey <kalit>`; bo‘lmasa o‘zbekcha matnni Gemini yoki bepul ovoz o‘qiydi

## Tuzilishi

```
tgcloud/
  handlers/   message · inline_query · callback_query · guest_message · stopped_message_generation
  lib/        tarjima, savol-javob, TTS/STT, tillar, dialektlar, kalitlar, ruxsatlar, kesh, debounce
  lib/vendor/lame.js   MP3 kodlovchi
  schema.js   baza jadvallari
```

Platforma qoidalari: [AGENTS.md](AGENTS.md) · SDK: [docs/tgcloud-sdk.md](docs/tgcloud-sdk.md)

## Litsenziyalar

O‘zbekcha ovoz: Gapiring by Gapi (https://gapi.uz), an adaptation of Kyutai Pocket TTS
(https://huggingface.co/kyutai/pocket-tts), CC BY 4.0.


`tgcloud/lib/vendor/lame.js` — [lamejs](https://github.com/zhuker/lamejs) 1.2.1
(LGPL), [LAME](https://lame.sourceforge.net) asosida. Fayl o‘zgartirilmagan,
faqat oxiriga ESM eksport qo‘shilgan.
