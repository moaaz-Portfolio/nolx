'use strict';
// فحص وسائط الأداة قبل التنفيذ. الموديل ممكن يبعت أي حاجة، فمفيش تنفيذ من غير فحص.

function typeOf(v) {
  if (Array.isArray(v)) return 'array';
  if (v === null) return 'null';
  return typeof v;
}

function checkValue(name, value, schema, errors) {
  const t = schema.type;
  if (t === 'string') {
    if (typeof value === 'number' && schema.acceptsNumber) value = String(value);
    if (typeof value !== 'string') { errors.push(`${name}: لازم نص`); return; }
    if (schema.minLength && value.length < schema.minLength) errors.push(`${name}: أقصر من ${schema.minLength}`);
    if (schema.maxLength && value.length > schema.maxLength) errors.push(`${name}: أطول من ${schema.maxLength}`);
    if (schema.enum && !schema.enum.includes(value)) errors.push(`${name}: لازم واحدة من ${schema.enum.join(', ')}`);
  } else if (t === 'number' || t === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value)) { errors.push(`${name}: لازم رقم`); return; }
    if (t === 'integer' && !Number.isInteger(value)) errors.push(`${name}: لازم رقم صحيح`);
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${name}: أقل من ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${name}: أكبر من ${schema.maximum}`);
  } else if (t === 'boolean') {
    if (typeof value !== 'boolean') errors.push(`${name}: لازم true أو false`);
  } else if (t === 'array') {
    if (!Array.isArray(value)) { errors.push(`${name}: لازم قائمة`); return; }
    if (schema.maxItems && value.length > schema.maxItems) errors.push(`${name}: أكتر من ${schema.maxItems} عنصر`);
    if (schema.items) value.forEach((item, i) => checkValue(`${name}[${i}]`, item, schema.items, errors));
  } else if (t === 'object') {
    if (typeOf(value) !== 'object') errors.push(`${name}: لازم كائن`);
  }
}

function validateArgs(tool, args) {
  const errors = [];
  const params = (tool.parameters && tool.parameters.properties) || {};
  const required = (tool.parameters && tool.parameters.required) || [];
  const input = args && typeof args === 'object' ? args : {};

  for (const key of required) {
    if (input[key] === undefined || input[key] === null || input[key] === '') errors.push(`${key}: مطلوب`);
  }
  for (const [key, schema] of Object.entries(params)) {
    if (input[key] === undefined || input[key] === null) continue;
    checkValue(key, input[key], schema, errors);
  }
  // مفاتيح زيادة: مسموحة بس متسجلة
  const extra = Object.keys(input).filter((k) => !params[k]);
  return { ok: errors.length === 0, errors, extra };
}

module.exports = { validateArgs };
