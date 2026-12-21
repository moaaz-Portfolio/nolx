'use strict';
// سجل الأدوات. أي ملف .js في src/tools بيتقرا لوحده، وبيبقى أداة متاحة للموديل
// من غير أي تعديل في البوت. الملف ممكن يصدّر أداة واحدة أو مصفوفة أدوات.
const fs = require('fs');
const path = require('path');
const { isRisk } = require('../security/permissions');
const audience = require('../security/audience');

function validateTool(tool, file) {
  const errors = [];
  if (!tool || typeof tool !== 'object') return ['الملف مش بيصدّر كائن'];
  if (!/^[a-z][a-z0-9_]{2,40}$/.test(String(tool.name || ''))) errors.push('name: حروف صغيرة وأرقام و_ بس');
  if (typeof tool.description !== 'string' || tool.description.length < 10) errors.push('description: نص واضح (10 حروف على الأقل)');
  if (!tool.parameters || tool.parameters.type !== 'object') errors.push('parameters: لازم JSON Schema نوعها object');
  if (!isRisk(tool.risk)) errors.push('risk: رقم صحيح من 0 لـ3');
  if (typeof tool.handler !== 'function') errors.push('handler: لازم دالة');
  // مين مسموح له بالأداة: غياب الحقل = صاحب الحساب بس (الفشل المقفول).
  if (tool.audience !== undefined && tool.audience !== audience.ROLES.GUEST && tool.audience !== audience.ROLES.OWNER) {
    errors.push("audience: 'guest' أو 'owner' بس");
  }
  return errors;
}

function load(dir, logger) {
  const tools = new Map();
  const problems = [];
  if (!fs.existsSync(dir)) return { tools, problems: [`مجلد الأدوات مش موجود: ${dir}`] };

  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'index.js' && !f.startsWith('_')).sort();
  for (const file of files) {
    const full = path.join(dir, file);
    let mod;
    try {
      mod = require(full);
    } catch (err) {
      problems.push(`${file}: ${err.message}`);
      if (logger) logger.error('tools: فشل تحميل', file, err.message);
      continue;
    }
    const list = Array.isArray(mod) ? mod : [mod];
    for (const tool of list) {
      const errors = validateTool(tool, file);
      if (errors.length) {
        problems.push(`${file} (${(tool && tool.name) || '?'}): ${errors.join('; ')}`);
        if (logger) logger.error('tools: أداة غير صالحة', file, errors.join('; '));
        continue;
      }
      if (tools.has(tool.name)) {
        problems.push(`${file}: اسم مكرر ${tool.name}`);
        continue;
      }
      tools.set(tool.name, { ...tool, source: file });
    }
  }
  return { tools, problems };
}

function schemas(tools, role = audience.ROLES.OWNER) {
  const out = [];
  for (const tool of audience.filter(role, tools).values()) {
    out.push({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters
      }
    });
  }
  return out;
}

function list(tools, role = audience.ROLES.OWNER) {
  return [...audience.filter(role, tools).values()].map((t) => ({ name: t.name, risk: t.risk, description: t.description.split('\n')[0], source: t.source }));
}

module.exports = { load, schemas, list, validateTool };
