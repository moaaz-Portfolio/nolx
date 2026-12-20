'use strict';
// كتالوج أدوات الشغل على النفس. الأدوات دي مش مسجلة في سجل الأدوات العادي
// (اللي الموديل بياخد schemas بتاعته كل جولة) — مسجلة في ملف واحد وبيتوصل
// بيها بـdev_tools وdev_tool_schema وdev_tool_run. كده خمسين شيمة مش بتتحمّل
// في كل جولة، والموديل بيسأل عن اللي محتاجه بس.
//
// قواعد إجبارية بتتنفذ وقت التحميل:
// - أي أداة بتغيّر كود البوت أو إعداده أو برومبته أو حالته لازم risk = 3.
// - أي أداة بتقرا حالة لازم تعلن readState: true (وكل ناتجها بيتمر على الحجب).
// - أي أداة بتكتب في الريبو لازم تعلن writesRepo: true (والمسار بيمر على
//   بوابة الملفات المحمية).
const fs = require('fs');
const path = require('path');
const { validateTool } = require('../index');
const { validateArgs } = require('../../security/validation');
const { redact } = require('../../security/redact');
const { truncate } = require('../../utils/text');
const protectedPaths = require('../../security/protected');

const GROUPS_DIR = path.join(__dirname, 'groups');

const GROUPS = {
  inspect: 'فحص النفس: الكود، اللوج، قاعدة البيانات، الإعداد، البرومبت، التكلفة، الفشل',
  verify: 'اختبار: مجموعة الاختبارات، اختبار واحد، فحص صياغة، فرق بين نسختين، هل التغيير بيكسر حاجة',
  patch: 'تحسين النفس: مسودة باتش، تطبيق على فرع، كوميت، رجوع، دروس محفوظة، حالة جيت',
  research: 'بحث: توثيق، بحث بمصادر، تلخيص صفحة، ترخيص مكتبة وآخر إصدار، هل الـAPI اتغيّر',
  diag: 'تشخيص: مساحة، ذاكرة، عمليات، أرشيف الحالة المشفّر، وجود سر، اتصال بالخدمات، وقت الأداة',
  util: 'أدوات مطوّر: أوامر في الساندبوكس، سكربت، تنسيق، توكنات، تحقق JSON، بصمة، base64',
  gaps: 'حلقة الفجوات: مهمة مش قادر عليها ← القدرة الناقصة ← أداة جديدة ← إعادة التشغيل ← سجل قبل/بعد',
  capability: 'قدرات كانت ناقصة: مستند ممسوح، نموذج حكومي، مقارنة أسعار، تتبع شحنة، تفريغ صوت، خطة سفر، مطابقة كشف حساب'
};

let cache = null;

function load(logger = null, { fresh = false } = {}) {
  if (cache && !fresh) return cache;
  const tools = new Map();
  const problems = [];
  if (!fs.existsSync(GROUPS_DIR)) {
    cache = { tools, problems: [`مجلد المجموعات مش موجود: ${GROUPS_DIR}`], groups: GROUPS };
    return cache;
  }
  const files = fs.readdirSync(GROUPS_DIR).filter((f) => f.endsWith('.js')).sort();
  for (const file of files) {
    const group = path.basename(file, '.js');
    let mod;
    try {
      mod = require(path.join(GROUPS_DIR, file));
    } catch (err) {
      problems.push(`${file}: ${err.message}`);
      continue;
    }
    const list = Array.isArray(mod) ? mod : [mod];
    for (const tool of list) {
      const errors = validateTool(tool, file);
      if (errors.length) {
        problems.push(`${file} (${(tool && tool.name) || '?'}): ${errors.join('; ')}`);
        continue;
      }
      if (!String(tool.name).startsWith('dev_')) {
        problems.push(`${file}: ${tool.name} لازم يبدأ بـdev_`);
        continue;
      }
      if (tool.mutates === true && tool.risk !== 3) {
        problems.push(`${file} (${tool.name}): أداة بتغيّر حاجة لازم risk 3، مش ${tool.risk}`);
        continue;
      }
      if (tools.has(tool.name)) {
        problems.push(`${file}: اسم مكرر ${tool.name}`);
        continue;
      }
      tools.set(tool.name, { ...tool, group, source: `dev/${file}` });
    }
  }
  cache = { tools, problems, groups: GROUPS };
  if (problems.length && logger) for (const p of problems) logger.error('devtools: مشكلة في الكتالوج', p);
  return cache;
}

function get(name) {
  const { tools } = load();
  return tools.get(String(name || '')) || null;
}

function riskOf(name) {
  const tool = get(name);
  return tool ? Number(tool.risk) : 3;
}

function summary(query = '', { group = null, max = 60 } = {}) {
  const { tools } = load();
  const q = String(query || '').trim().toLowerCase();
  const rows = [];
  for (const tool of tools.values()) {
    if (group && tool.group !== group) continue;
    if (q && !(`${tool.name} ${tool.description} ${tool.group}`.toLowerCase().includes(q))) continue;
    rows.push({ name: tool.name, group: tool.group, risk: tool.risk, description: String(tool.description).split('\n')[0].slice(0, 140) });
    if (rows.length >= max) break;
  }
  return rows;
}

function schemaOf(name) {
  const tool = get(name);
  if (!tool) return null;
  return {
    name: tool.name,
    group: tool.group,
    risk: tool.risk,
    mutates: Boolean(tool.mutates),
    writesRepo: Boolean(tool.writesRepo),
    readState: Boolean(tool.readState),
    description: tool.description,
    parameters: tool.parameters
  };
}

// معاينة الموافقة: النص اللي صاحب البوت بيشوفه قبل ما يضغط موافق. للباتش
// والتغييرات، بيبقى الفرق بالحرف.
async function previewFor(name, args) {
  const tool = get(name);
  if (!tool || typeof tool.approvalPreview !== 'function') return '';
  try {
    const text = await tool.approvalPreview(args || {});
    return truncate(redact(String(text || '')), 1600);
  } catch (err) {
    return `(مقدرتش أحسب المعاينة: ${err.message})`;
  }
}

async function run(name, args, ctx) {
  const tool = get(name);
  if (!tool) {
    const near = summary(String(name || '').slice(0, 20), { max: 5 }).map((t) => t.name);
    throw Object.assign(new Error(`مفيش أداة اسمها ${name}. ${near.length ? `قريب منها: ${near.join(', ')}` : 'شوف dev_tools'}`), { code: 'NO_TOOL' });
  }
  const check = validateArgs(tool, args || {});
  if (!check.ok) throw Object.assign(new Error(`وسائط غلط لـ${name}: ${check.errors.join(' | ')}`), { code: 'BAD_ARGS' });

  // أي حاجة بتغيّر كود أو إعداد أو حالة: لازم البصمة الأمنية زي ما هي. لو
  // ملفات البوابة اتغيّرت من برّه مسار الأدوات، بنرفض بدل ما نعدّل على أساس
  // بوابة مش مضمونة.
  if (tool.mutates === true || Number(tool.risk) >= 2) {
    const state = protectedPaths.drift();
    if (!state.ok) {
      throw Object.assign(new Error(
        `وقفت: بصمة ملفات الأمان اتغيّرت (${state.reason}). ${state.changed.map((c) => c.path).join(', ') || 'manifest ناقص'}. `
        + 'الأدوات اللي بتغيّر حاجة مش هتشتغل لحد ما صاحب البوت يراجع التغيير ويبصم الملفات من جديد.'
      ), { code: 'SECURITY_DRIFT' });
    }
  }

  const started = Date.now();
  const result = await tool.handler(args || {}, ctx || {});
  const ms = Date.now() - started;
  const text = typeof result === 'string'
    ? result
    : (result && typeof result === 'object' && result.text != null ? String(result.text) : JSON.stringify(result, null, 2));
  const out = {
    tool: name,
    group: tool.group,
    risk: tool.risk,
    ms,
    text: truncate(redact(text), 12000)
  };
  if (result && typeof result === 'object' && (result.photos || result.documents)) {
    out.photos = result.photos;
    out.documents = result.documents;
  }
  return out;
}

module.exports = { load, get, riskOf, summary, schemaOf, previewFor, run, GROUPS, GROUPS_DIR };
