'use strict';
// كوربس عربي واقعي: رسايل بلهجة صاحبه بالظبط (قصيرة، سريعة، فيها أخطاء كتابة،
// حروف مكررة، كلمات لاصقة، إنجليزي مخلوط، أرقام، وسحب للرسالة).
//
// كل سطر فيه القرار الصح: task (شغل بأدوات) ولا chat (كلام)، وإيه نوع الشغل
// (action). ده الفيكستشر اللي بيتشغّل عليه tests/arabic.js، وأي تعديل في طبقة
// العربي بيتقاس عليه من غير نت.
//
// المصدر: رسايله الحقيقية في الشات (typos، "يبني"، "يسطا"، "بقا"، "اهو"، "دا")،
// والحاجات اللي اتقاست في الريبو: "شيل الرسالة" و"أحمد شوقي" وغيرهما.
//
// الكوربس ده مجموعة تقييم: القرار الصح مكتوب لكل سطر. في المنتج الموديل هو اللي
// بيقرر، والكوربس بيتشغّل على الأرضية (fallbackIntent) عشان تفضل مقاسة ومعروفة،
// وعلى الموديل لما يبقى فيه مفتاح. القرارات هنا هي المرجع في الحالتين.
//
// defect: true = واحد من الحاجات اللي اتثبت إنها بتفشل قبل التعديل. بيتحسب لوحده.

module.exports = {
  version: 1,
  items: [
    // ---------------------------------------------- أوامر قصيرة (اتثبت فشلها)
    { text: 'شيل الرسالة', route: 'task', action: 'ask', kind: 'أمر قصير', defect: true },
    { text: 'ظبطلي الحساب', route: 'task', action: 'ask', kind: 'أمر قصير', defect: true },
    { text: 'روح للصفحة', route: 'task', action: 'browse', kind: 'أمر قصير', defect: true },
    { text: 'نضف الملفات', route: 'task', action: 'file', kind: 'أمر قصير', defect: true },
    { text: 'كلمه', route: 'task', action: 'message', kind: 'أمر قصير', defect: true },
    { text: 'جرب تاني', route: 'task', action: 'ask', kind: 'أمر قصير', defect: true },

    // ---------------------------------------------- أوامر قصيرة تانية
    { text: 'ابعتلي اللينك', route: 'task', action: 'message', kind: 'أمر قصير' },
    { text: 'افتح الموقع', route: 'task', action: 'browse', kind: 'أمر قصير' },
    { text: 'هاتلي الأسعار', route: 'task', action: 'search', kind: 'أمر قصير' },
    { text: 'امسح الملف', route: 'task', action: 'file', kind: 'أمر قصير' },
    { text: 'رتبلي الملفات', route: 'task', action: 'file', kind: 'أمر قصير' },
    { text: 'لخصلي المقالة', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'ترجم الكلام ده', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'اكتب تقرير', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'راجع الفاتورة', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'قارن بين الاتنين', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'احسب الضريبة', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'جرب المفتاح تاني', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'عيد من الأول', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'كمل', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'ابدأ', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'استنى', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'بص على الصفحة', route: 'task', action: 'browse', kind: 'أمر قصير' },
    { text: 'دور على أرخص واحد', route: 'task', action: 'search', kind: 'أمر قصير' },
    { text: 'شغل الفيديو', route: 'task', action: 'image', kind: 'أمر قصير' },
    { text: 'اقفل الشات', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'كبر الصورة', route: 'task', action: 'image', kind: 'أمر قصير' },
    { text: 'اقرا اللي فيها', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'احذف الخطوة التالتة', route: 'task', action: 'file', kind: 'أمر قصير' },
    { text: 'ابعت رسالة لصاحبي', route: 'task', action: 'message', kind: 'أمر قصير' },

    // ---------------------------------------------- طلبات بصيغة مش أمر
    { text: 'محتاج منك حاجة صغيرة', route: 'task', action: 'ask', kind: 'طلب' },
    { text: 'عايز أعرف سعر الشحن', route: 'task', action: 'search', kind: 'طلب' },
    { text: 'ممكن تعمللي تقرير', route: 'task', action: 'ask', kind: 'طلب' },
    { text: 'لو سمحت ابعت اللينك', route: 'task', action: 'message', kind: 'طلب' },
    { text: 'نفسي أعرف مواعيد القطر', route: 'task', action: 'ask', kind: 'طلب' },
    { text: 'ينفع تجيبلي الأسعار', route: 'task', action: 'search', kind: 'طلب' },
    { text: 'عايز اغير الأيدي', route: 'task', action: 'ask', kind: 'طلب' },
    { text: 'محتاج تفاصيل أكتر', route: 'task', action: 'ask', kind: 'طلب' },

    // ---------------------------------------------- أسئلة
    { text: 'بكام الآيفون ١٥', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'سعر الدولار كام', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'فين أقرب صيدلية', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'امتى القطر بيقف', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'ازاي اغير الباسورد', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'ليه النت واقف', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'مين رئيس مصر', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'هو فيه توصيل', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'إيه أسعار الذهب النهاردة', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'مواصفات الجهاز إيه', route: 'task', action: 'device', kind: 'سؤال' },
    { text: 'كام مساحة التخزين', route: 'task', action: 'device', kind: 'سؤال' },
    { text: 'فيه كام جيجا رام', route: 'task', action: 'device', kind: 'سؤال' },
    { text: 'وصلت لفين', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'خلصت ولا لسه', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'أحدث أخبار التقنية', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'ما هي أسعار الذهب النهاردة', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'أخبار مصر النهاردة', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'مش فاهم', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'مش فاهم حاجة', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'مش واضحة', route: 'task', action: 'ask', kind: 'سؤال' },

    // ---------------------------------------------- أسماء ومواضيع (اتثبت فشلها)
    { text: 'أحمد شوقي', route: 'task', action: 'ask', kind: 'اسم', defect: true },
    { text: 'محمد صلاح', route: 'task', action: 'ask', kind: 'اسم', defect: true },
    { text: 'سمارت اكاديمي', route: 'task', action: 'ask', kind: 'اسم' },
    { text: 'أحمد شوقي الشاعر', route: 'task', action: 'ask', kind: 'اسم' },
    { text: 'محمد صلاح ليفربول', route: 'task', action: 'ask', kind: 'اسم' },
    { text: 'فاتورة الكهربا', route: 'task', action: 'ask', kind: 'موضوع' },
    { text: 'نتيجة الثانوية العامة', route: 'task', action: 'ask', kind: 'موضوع' },
    { text: 'أسعار البطاطس', route: 'task', action: 'search', kind: 'موضوع' },
    { text: 'طريقة تشغيل السيرفر', route: 'task', action: 'ask', kind: 'موضوع' },
    { text: 'خطوات عمل الحساب', route: 'task', action: 'ask', kind: 'موضوع' },
    { text: 'خطة لشغل الأسبوع', route: 'task', action: 'plan', kind: 'موضوع' },
    { text: 'تقرير أسبوعي', route: 'task', action: 'ask', kind: 'موضوع' },
    { text: 'ايميل لمديري', route: 'task', action: 'message', kind: 'موضوع' },
    { text: 'رسالة لصاحبي', route: 'task', action: 'message', kind: 'موضوع' },
    { text: 'معلومات عن الفيزا', route: 'task', action: 'search', kind: 'موضوع' },

    // ---------------------------------------------- أخطاء كتابة وحروف مكررة
    { text: 'شلل الرسالة', route: 'task', action: 'ask', kind: 'غلطة كتابة' },
    { text: 'ظبطللى الحساب', route: 'task', action: 'ask', kind: 'غلطة كتابة' },
    { text: 'نضف الملفاااات', route: 'task', action: 'file', kind: 'حروف مكررة' },
    { text: 'افتحلى الموقع', route: 'task', action: 'browse', kind: 'غلطة كتابة' },
    { text: 'هاتللى الاسعار', route: 'task', action: 'search', kind: 'غلطة كتابة' },
    { text: 'ابعتلى اللينك', route: 'task', action: 'message', kind: 'غلطة كتابة' },
    { text: 'الباسورد بتاع الشبكه ايه', route: 'task', action: 'ask', kind: 'غلطة كتابة' },
    { text: 'الرساله الاخيره فين', route: 'task', action: 'ask', kind: 'غلطة كتابة' },
    { text: 'الملفات فين يا نولكس', route: 'task', action: 'file', kind: 'غلطة كتابة' },
    { text: 'يبني شوف الرسالة', route: 'task', action: 'ask', kind: 'غلطة كتابة' },
    { text: 'يسطا افتح الصفحة', route: 'task', action: 'browse', kind: 'غلطة كتابة' },
    { text: 'خش على الموقع', route: 'task', action: 'browse', kind: 'غلطة كتابة' },
    { text: 'جرب كده تاني بقا', route: 'task', action: 'ask', kind: 'غلطة كتابة' },
    { text: 'لاااا شيلها', route: 'task', action: 'ask', kind: 'حروف مكررة' },
    { text: 'اييييه ده', route: 'chat', action: 'chat', kind: 'حروف مكررة' },
    { text: 'تمامممم', route: 'chat', action: 'chat', kind: 'حروف مكررة' },
    { text: 'شكراااا', route: 'chat', action: 'chat', kind: 'حروف مكررة' },
    { text: 'ههههههههه', route: 'chat', action: 'chat', kind: 'حروف مكررة' },

    // ---------------------------------------------- إنجليزي مخلوط
    { text: 'search for the cheapest vps', route: 'task', action: 'search', kind: 'إنجليزي' },
    { text: 'find me a used phone', route: 'task', action: 'search', kind: 'إنجليزي' },
    { text: 'book a table for two', route: 'task', action: 'ask', kind: 'إنجليزي' },
    { text: 'open the pdf', route: 'task', action: 'file', kind: 'إنجليزي' },
    { text: 'download this file', route: 'task', action: 'file', kind: 'إنجليزي' },
    { text: 'summarize this thread', route: 'task', action: 'ask', kind: 'إنجليزي' },
    { text: 'حول النص ده to English', route: 'task', action: 'ask', kind: 'إنجليزي' },
    { text: 'عايز laptop تحت 20 الف', route: 'task', action: 'ask', kind: 'إنجليزي' },
    { text: 'اشتري iphone 15 من امازون', route: 'task', action: 'ask', kind: 'إنجليزي' },
    { text: 'سجل login في الموقع', route: 'task', action: 'browse', kind: 'إنجليزي' },
    { text: 'fix the wifi', route: 'task', action: 'ask', kind: 'إنجليزي' },
    { text: 'check the price', route: 'task', action: 'search', kind: 'إنجليزي' },
    { text: 'ايه الفرق بين RTX 4060 و 4070', route: 'task', action: 'search', kind: 'إنجليزي' },
    { text: 'hi', route: 'chat', action: 'chat', kind: 'إنجليزي' },
    { text: 'ok', route: 'chat', action: 'chat', kind: 'إنجليزي' },
    { text: 'thanks', route: 'chat', action: 'chat', kind: 'إنجليزي' },
    { text: 'lol', route: 'chat', action: 'chat', kind: 'إنجليزي' },

    // ---------------------------------------------- أرقام وروابط وملفات
    { text: 'https://example.com/x', route: 'task', action: 'read', kind: 'لينك' },
    { text: 'https://maps.google.com/maps?q=cairo', route: 'task', action: 'read', kind: 'لينك' },
    { text: 'ابعتلي على 01000000000', route: 'task', action: 'message', kind: 'رقم' },
    { text: 'الملف ده report.pdf', route: 'task', action: 'file', kind: 'ملف' },
    { text: 'عايز التقرير في ملف', route: 'task', action: 'file', kind: 'ملف' },
    { text: 'احسب 2500 جنيه على 14%', route: 'task', action: 'ask', kind: 'رقم' },
    { text: 'رقم الأوردر 5986493287', route: 'task', action: 'ask', kind: 'رقم' },
    { text: '4 مليون دي كام اوضه', route: 'task', action: 'search', kind: 'رقم' },
    { text: 'فكرني بكرة الساعة ٩', route: 'task', action: 'schedule', kind: 'ميعاد' },
    { text: 'نبهني كل يوم الصبح', route: 'task', action: 'schedule', kind: 'ميعاد' },
    { text: 'افتكر إن الأوردر اتأخر', route: 'task', action: 'remember', kind: 'ذاكرة' },

    // ---------------------------------------------- سحب الرسالة (mistake)
    { text: 'مش قصدي', route: 'chat', action: 'retract', kind: 'سحب', defect: true },
    { text: 'مش قصدى', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'مشقصدي', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'انا مش قاصد', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'مقصدتش', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'مقصودش', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'مش ده قصدي', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'مكنتش اقصد', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'كتبتها بالغلط', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'كتبته بالغلط', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'معلش كتبت الرسالة دي بالغلط', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'الرسالة دي غلط', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'بالغلط خلاص', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'متجاهلها خلاص', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'تجاهل اللي قلته', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'انسى الموضوع', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'انسي الرسالة دي', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'مش ده المقصود', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'غلط في الكتابة', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'my bad wrong message', route: 'chat', action: 'retract', kind: 'سحب' },

    // ---------------------------------------------- تصحيح (سحب + طلب جديد)
    { text: 'لأ مش قصدي، عايز حاجة تانية', route: 'task', action: 'ask', kind: 'تصحيح' },
    { text: 'مش ده، عايز حاجة تانية خالص', route: 'task', action: 'ask', kind: 'تصحيح' },
    { text: 'لا لا، أنا أقصد التاني', route: 'task', action: 'ask', kind: 'تصحيح' },
    { text: 'استنى، أنا كنت بقول حاجة تانية', route: 'task', action: 'ask', kind: 'تصحيح' },

    // ---------------------------------------------- كلام اجتماعي
    { text: 'تمام', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'ماشي', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'اه', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'لأ', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'هههههه', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'شكرا', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'تسلم', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'صباح الخير', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'مساء الخير', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'ازيك', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'إزيك يا نولكس', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'عامل ايه', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'إيه الأخبار', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'اخبارك', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'يلا', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'دوري', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'كسبت', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'خسرت', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'بحبك', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'انت مين', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'انت بتعمل ايه', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'اسمك ايه', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'خلاص', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'طيب', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'اوك', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'هاي', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'تصبح على خير', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'باي', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'معلش', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'ربنا يكرمك', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'مفيش حاجة', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'كفاية', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'بس', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'بلاش', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'ايه ده', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'هو ايه', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'الله ينور', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'مع السلامة', route: 'chat', action: 'chat', kind: 'كلام' },

    // ---------------------------------------------- سطور شاردة
    { text: 'x', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: 'o', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: '1', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: '؟', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: '؟؟', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: '...', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: 'أ', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: 'مم', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: 'ها', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: 'هاا', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: '👍', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: '😂😂', route: 'chat', action: 'chat', kind: 'شارد' },
    { text: 'zxcvbn', route: 'chat', action: 'chat', kind: 'شارد' }
  ],

  // صلة نتايج البحث: كل سطر استعلام + نتيجة، والصح إنها متعلقة ولا لأ.
  // ده اللي كان بيكسر: الاسم العربي القصير (كل كلماته أقل من ٥ حروف) بقى
  // "مفيهوش كلمة مميزة"، فالصفحة اللي عنوانها هو الاستعلام بالظبط اترمت.
  search: [
    {
      query: 'أحمد شوقي', defect: true,
      relevant: [{ title: 'أحمد شوقي - ويكيبيديا', snippet: 'أحمد شوقي شاعر مصري من رواد الشعر العربي' }],
      irrelevant: [
        { title: 'أسعار الذهب اليوم في مصر', snippet: 'سعر جرام الذهب عيار 21' },
        { title: 'أحمد حسن - لاعب كرة', snippet: 'لاعب مصري سابق' }
      ]
    },
    {
      query: 'محمد صلاح', defect: true,
      relevant: [{ title: 'محمد صلاح - ليفربول', snippet: 'لاعب كرة قدم مصري' }],
      irrelevant: [{ title: 'محمد صالح - داعية', snippet: 'خطب ودروس' }]
    },
    {
      query: 'سمارت اكاديمي',
      relevant: [{ title: 'منصة سمارت اكاديمي', snippet: 'التسجيل في منصة سمارت اكاديمي' }],
      irrelevant: [{ title: 'أكاديمية الشرطة', snippet: 'شروط القبول' }]
    },
    {
      query: 'أحمد شوقي الشاعر',
      relevant: [{ title: 'أحمد شوقي - ويكيبيديا', snippet: 'أحمد شوقي شاعر مصري' }],
      irrelevant: [{ title: 'أسعار الذهب اليوم', snippet: 'سعر الذهب' }]
    },
    {
      query: 'منصة سمارت اكاديمي محمد طلبة',
      relevant: [{ title: 'سمارت اكاديمي', snippet: 'منصة تعليمية' }],
      irrelevant: [{ title: 'محمد طلبة - فيسبوك', snippet: 'صفحة شخصية' }]
    },
    {
      query: 'prime minister of Italy 2026',
      relevant: [{ title: 'Prime Minister of Italy - Wikipedia', snippet: 'The prime minister of Italy is the head of government' }],
      irrelevant: [{ title: 'Prime Video: Watch movies', snippet: 'Stream popular movies and TV shows' }]
    },
    {
      query: 'رئيس وزراء إيطاليا الحالي 2026',
      relevant: [{ title: 'رئيس وزراء إيطاليا', snippet: 'رئيس وزراء إيطاليا هو رئيس الحكومة الإيطالية' }],
      irrelevant: [{ title: 'كيفية رسم عين واقعية', snippet: 'خطوات رسم العين بالقلم' }]
    },
    {
      query: 'بكام ايفون 16 في مصر',
      relevant: [{ title: 'سعر ايفون 16 في مصر', snippet: 'ايفون 16 برو 256 جيجا' }],
      irrelevant: [{ title: 'سعر الدولار اليوم', snippet: 'الدولار مقابل الجنيه' }]
    },
    {
      query: 'فاتورة الكهربا',
      relevant: [{ title: 'طريقة حساب فاتورة الكهربا', snippet: 'شرائح الاستهلاك' }],
      irrelevant: [{ title: 'أخبار الرياضة', snippet: 'نتائج المباريات' }]
    },
    {
      query: 'نولكس',
      relevant: [{ title: 'NOLX', snippet: 'نولكس - مساعد شخصي' }],
      irrelevant: [{ title: 'أسعار اللابتوبات', snippet: 'أرخص لابتوب' }]
    },
    {
      query: 'RTX 4060 سعر',
      relevant: [{ title: 'سعر RTX 4060 في مصر', snippet: 'كارت شاشة' }],
      irrelevant: [{ title: 'كارت شاشة GTX 1650', snippet: 'سعر قديم' }]
    }
  ]
};
