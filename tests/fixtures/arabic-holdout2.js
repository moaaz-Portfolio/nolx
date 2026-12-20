'use strict';
// هولد-أوت #٢: اتكتب بعد ما الأرضية اتظبطت على الهولد-أوت الأول (اللي بقى
// جزء من التدريب من اللحظة دي). رسايل جديدة خالص، ونفس القاعدة: محدش يعدّل
// الأرضية عشان السطور دي تعدّي.
module.exports = {
  version: 2,
  frozenAt: '2026-12-20',
  items: [
    { text: 'نضف الشاشة', route: 'task', action: 'ask', kind: 'أمر' },
    { text: 'وصل الشاحن', route: 'task', action: 'ask', kind: 'أمر' },
    { text: 'فك الضغط عن الملف', route: 'task', action: 'file', kind: 'أمر' },
    { text: 'حمل الفيديو', route: 'task', action: 'file', kind: 'أمر' },
    { text: 'صور الشاشة', route: 'task', action: 'image', kind: 'أمر' },
    { text: 'بعت للتاني', route: 'task', action: 'message', kind: 'أمر' },
    { text: 'رجعلي الخبر', route: 'task', action: 'search', kind: 'أمر' },
    { text: 'شوفلي مين اتصل', route: 'task', action: 'ask', kind: 'أمر' },
    { text: 'جرب تاني بعد شوية', route: 'task', action: 'ask', kind: 'أمر' },
    { text: 'اقفل الكمبيوتر', route: 'task', action: 'ask', kind: 'أمر' },
    { text: 'حول الملف لبي دي اف', route: 'task', action: 'file', kind: 'أمر' },
    { text: 'امسح الكلام اللي فوق', route: 'task', action: 'ask', kind: 'أمر' },
    { text: 'ابدأ من جديد', route: 'task', action: 'ask', kind: 'أمر' },
    { text: 'كمل من غيري', route: 'task', action: 'ask', kind: 'أمر' },
    { text: 'اسألني تاني بعدين', route: 'task', action: 'schedule', kind: 'أمر' },

    { text: 'عايز أعرف مين صاحب الرقم ده', route: 'task', action: 'search', kind: 'طلب' },
    { text: 'محتاج مساعدة في الفورم', route: 'task', action: 'ask', kind: 'طلب' },
    { text: 'يا ريت تجيبلي الأخبار', route: 'task', action: 'search', kind: 'طلب' },
    { text: 'تقدر تحسبلي المبلغ', route: 'task', action: 'ask', kind: 'طلب' },

    { text: 'فين أروح', route: 'task', action: 'search', kind: 'سؤال' },
    { text: 'امتى يفتح', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'كام واحد فاضل', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'ليه مش شغال', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'ازاي أطفي التنبيهات', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'مين اللي بعت', route: 'task', action: 'ask', kind: 'سؤال' },
    { text: 'هل فيه بديل', route: 'task', action: 'ask', kind: 'سؤال' },

    { text: 'كريم عبد العزيز', route: 'task', action: 'ask', kind: 'اسم' },
    { text: 'سارة سلامة', route: 'task', action: 'ask', kind: 'اسم' },
    { text: 'حساب التليفون', route: 'task', action: 'ask', kind: 'موضوع' },
    { text: 'مواعيد القطر', route: 'task', action: 'search', kind: 'موضوع' },
    { text: 'مصاريف الشهر', route: 'task', action: 'ask', kind: 'موضوع' },

    { text: 'كنت غلطان', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'ماكنش قصدي كده', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'معلش انسى اللي قلته', route: 'chat', action: 'retract', kind: 'سحب' },
    { text: 'الرسالة اللي فوق دي مش صح', route: 'chat', action: 'retract', kind: 'سحب' },

    { text: 'حاضر يا فندم', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'تسلم إيدك', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'صباح الخير يا صاحبي', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'اخبار الدنيا ايه', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'هو انت فاهم', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'مممم', route: 'chat', action: 'chat', kind: 'كلام' },
    { text: 'لا لا خلاص', route: 'chat', action: 'chat', kind: 'كلام' }
  ]
};
