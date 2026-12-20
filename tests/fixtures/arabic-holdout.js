'use strict';
// هولد-أوت: رسايل جديدة كتبت بعد ما الأرضية اتقفلت، عشان الرقم يبقى قياس
// تعميم مش قياس حفظ. **محدش يعدّل الأرضية عشان السطور دي تعدّي** — أي تعديل
// بعد كده بيحوّلها لمجموعة تدريب، وساعتها لازم هولد-أوت جديد.
//
// نفس الشكل بتاع الكوربس الأساسي، بس الحاجات هنا مش موجودة في القاموس ولا
// اتجربت قبل كده (أفعال، أسماء، صيغ، وأخطاء كتابة جديدة).

module.exports = {
  version: 1,
  frozenAt: '2026-12-20',
  items: [
    { text: 'بصلي على الأسعار', route: 'task', action: 'search', kind: 'أمر قصير' },
    { text: 'هاتلي خبر عن البورصة', route: 'task', action: 'search', kind: 'أمر قصير' },
    { text: 'جيبلي رقم المطعم', route: 'task', action: 'search', kind: 'أمر قصير' },
    { text: 'رتب السرير', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'كلم امك', route: 'task', action: 'message', kind: 'أمر قصير' },
    { text: 'ظبط الساعة', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'جرب تاني لو سمحت', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'شيل الصورة دي', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'اكتبلي رسالة للبنك', route: 'task', action: 'message', kind: 'أمر قصير' },
    { text: 'ابحث عن وظيفة محاسب', route: 'task', action: 'search', kind: 'أمر قصير' },
    { text: 'قارنلي بين العرضين', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'احسبلي الفايدة', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'لخصلي الخبر ده', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'ترجملي الكلام', route: 'task', action: 'ask', kind: 'أمر قصير' },
    { text: 'افتحلي اليوتيوب', route: 'task', action: 'browse', kind: 'أمر قصير' },
    { text: 'سجلني في الموقع', route: 'task', action: 'browse', kind: 'أمر قصير' },
    { text: 'ابعتله الرسالة', route: 'task', action: 'message', kind: 'أمر قصير' },

    { text: 'عايز ألغي الاشتراك', route: 'task', action: 'ask', kind: 'طلب' },
    { text: 'محتاج أعرف مواعيد العمل', route: 'task', action: 'search', kind: 'طلب' },
    { text: 'ممكن تجيبلي الأسعار', route: 'task', action: 'search', kind: 'طلب' },

    { text: 'ايه أسعار البنزين', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'كام سعر الدولار', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'فين مكتب البريد', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'امتى الأجازة', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'ازاي أسجل في الموقع', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'ليه الفاتورة غالية', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'مين وكيل المرسيدس', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'هو فيه خصم', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'مش فاهم والله', route: 'task', action: 'ask', kind: 'سؤال' },

    { text: 'أحمد فؤاد', route: 'task', action: 'ask', kind: 'اسم' },
    { text: 'منى زكي', route: 'task', action: 'ask', kind: 'اسم' },
    { text: 'مصطفى محمود', route: 'task', action: 'ask', kind: 'اسم' },
    { text: 'نتيجة الكلية', route: 'task', action: 'ask', kind: 'موضوع' },
    { text: 'سعر البنزين', route: 'task', action: 'search', kind: 'موضوع' },
    { text: 'تقرير الشهر', route: 'task', action: 'ask', kind: 'موضوع' },

    { text: 'مش قصدي والله', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'مكنش قصدي', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'انا اسف كتبتها غلط', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'معلش تجاهل الرسالة', route: 'chat', action: 'retract', kind: 'سحب' },

    { text: 'تمام يا باشا', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'ماشي كده', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'شكرا يا نولكس', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'صباح الفل', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'ازيك يا صحبي', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'اوكي', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'سيبك منه', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'هههه', route: 'chat', action: 'chat', kind: 'كلام' },

    { text: 'https://nolx.app', route: 'task', action: 'read', kind: 'لينك' },
    { text: '01012345678', route: 'task', action: 'ask', kind: 'رقم' }
  ]
};
