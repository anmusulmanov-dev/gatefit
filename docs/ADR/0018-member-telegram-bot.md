# ADR 0018: A'zolar uchun Telegram bot

Sana: 2026-12-09. Holat: qabul qilingan.

## Kontekst

A'zolar o'z abonementi (qolgan kunlar va tashriflar, mashg'ulot kunlari), tashriflari, to'lovlari va do'kondagi xaridlarini Telegram'da ko'rishni xohlaydi. Keyingi qadamlarda QR kod (Mini App), kirish kodi va eslatmalar ham shu bot orqali keladi.

## Qaror

1. **Xodimlar boti bilan bitta bot** (ADR 0017). Chat yoki xodimniki, yoki a'zoniki, ikkalasi birga emas: xodim chatiga telefon yuborilsa rad etiladi, a'zo chatida xodim kodi ishlamaydi.
2. **Ulash telefon raqam bilan.** A'zo "Telefon raqamni yuborish" tugmasini bosadi, Telegram raqamni tasdiqlaydi. Faqat `contact.user_id` yuboruvchining o'zi bo'lsa qabul qilinadi: boshqaning kontakti yoki qo'lda yozilgan raqam hech narsani ulamaydi.
3. **Raqam bo'yicha zallar.** SECURITY DEFINER `telegram_member_organizations_by_phone` shu raqamli a'zo bor tashkilotlar id sini qaytaradi. Har birida RLS ostida tarifda `member_telegram` moduli (Standard) bormi tekshiriladi va `telegram_member_links` ga yoziladi.
4. **Bir necha zal:** bitta chat, har zalda alohida bog'lanish, bittasi "tanlangan" (`selected`, chat bo'yicha unique). "Zal: …" tugmasi bilan almashtiriladi. Ro'yxat `telegram_member_links_of_chat` dan.
5. **Har javobda qayta tekshiruv:** modul hali bormi, a'zo arxivlanmaganmi va telefoni bog'lanishdagi bilan bir xilmi. Raqam o'zgargan yoki a'zo arxivlangan bo'lsa, bog'lanish bekor qilinadi va raqam qayta so'raladi.
6. **Ma'lumot egasi bo'lgan modullardan:** `MembershipsService.listOfMember`, `PaymentsService.listOfMember` (a'zo ilovasi bilan umumiy), `InvoicesService.purchasesOfMember`, `AccessService.memberVisits`, `MembersService.findByPhone` / `findForBot`. Sanalar a'zoning asosiy filiali soatida.
7. **Uzish:** `/stop` barcha zallardagi bog'lanishlarni bekor qiladi.
