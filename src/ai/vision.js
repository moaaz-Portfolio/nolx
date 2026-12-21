'use strict';
// فحص بصري: موديل نظر منفصل بيبص على لقطة الصفحة ويرجّع كلام عن اللي فيها.
// الموديل الأساسي مش لازم يكون بيشوف — لو مش بيشوف، لسه في عين بتبص.
//
// قواعد:
// - صورة واحدة، سؤال قصير، رد قصير. ده رأي تاني مش وكيل تاني.
// - مابيخترعش: صورة فاضية أو نداء فشل → بيقول كده، مش «الصفحة تمام».
// - بياخد بريف الصفحة معاه، عشان يحكم على المطلوب مش على العموم.

const fs = require('fs');
const { createProvider } = require('./provider');

const PROMPT = [
  'انت بتبص على لقطة صفحة ويب حد بناها. مهمتك تشوف بعينك وتقول اللي مش مظبوط.',
  'قول بالعربي المصري، بجمل قصيرة:',
  '- حاجة مقروءة غلط أو مش مقروءة (نص متداخل، خط صغير، تباين وحش).',
  '- حاجة طالعة برّه الإطار أو بتتقص (صور، جداول، أزرار).',
  '- حاجة شكلها ناقصة (مكان فاضي واضح، صورة مش محمّلة، أيقونة مكسورة).',
  '- لو الصفحة فاضية أو بيضا، قول «الصفحة فاضية» في أول سطر وخلاص.',
  'ماتخترعش عيوب مش شايفها. لو الشكل سليم قول «الشكل سليم» واذكر أكتر حاجتين لافتين.',
  'أقصى ٦ سطور.'
].join('\n');

function dataUriFor(file) {
  const buf = fs.readFileSync(file);
  const ext = String(file).toLowerCase().endsWith('.jpg') || String(file).toLowerCase().endsWith('.jpeg')
    ? 'image/jpeg' : 'image/png';
  return { uri: `data:${ext};base64,${buf.toString('base64')}`, bytes: buf.length };
}

// مفيش موديل نظر متاح؟ بنقول الحقيقة بدل ما نسكت.
async function review({ file, brief, config, logger }) {
  const v = (config && config.vision) || {};
  if (v.enabled === false) return { ok: false, reason: 'الفحص البصري مقفول في الإعداد.' };
  let shot;
  try {
    shot = dataUriFor(file);
  } catch (err) {
    return { ok: false, reason: 'مقدرتش أقرا الصورة: ' + (err.message || err) };
  }
  // صورة صغيرة أوي = غالبًا بيضا أو فاضية. بنقول كده بدل ما نبعت صورة فاضية
  // لموديل ممكن يقول عليها «تمام».
  if (shot.bytes < 1500) return { ok: false, reason: 'الصورة فاضية (حجمها ' + shot.bytes + ' بايت).' };

  const model = String(v.model || '').trim();
  if (!model) return { ok: false, reason: 'مفيش موديل نظر مضبوط في الإعداد.' };
  const visionConfig = {
    ...config,
    model: {
      ...config.model,
      name: model,
      baseUrl: v.baseUrl || config.model.baseUrl,
      apiKey: v.apiKey || config.model.apiKey,
      fallbacks: []
    }
  };
  let provider;
  try {
    provider = createProvider(visionConfig, logger || { info() {}, warn() {}, error() {}, debug() {} });
  } catch (err) {
    return { ok: false, reason: 'موديل النظر مش متاح: ' + (err.message || err) };
  }
  try {
    const res = await provider.chat({
      messages: [
        { role: 'system', content: PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'بريف الصفحة: ' + String(brief || 'صفحة ويب من مشروع صاحبي') },
            { type: 'image_url', image_url: { url: shot.uri } }
          ]
        }
      ],
      maxTokens: 400,
      temperature: 0.1,
      tools: []
    });
    // provider.chat بيرجّع { message: { content }, model } — مش content على
    // المستوى الأول. لو الموديل رد بمصفوفة أجزاء، بنجمع النص منها.
    const raw = res && res.message ? res.message.content : (res && res.content);
    const text = String(Array.isArray(raw) ? raw.map((p) => (p && p.text) || '').join('\n') : (raw || '')).trim();
    if (!text) return { ok: false, reason: 'موديل النظر رجّع كلام فاضي.' };
    return { ok: true, text, model };
  } catch (err) {
    return { ok: false, reason: 'الفحص البصري فشل: ' + (err.message || err) };
  }
}

module.exports = { review, dataUriFor, PROMPT };
