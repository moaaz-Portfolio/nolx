'use strict';
// مجموعة أدوات المطوّر: تنفيذ أمر أو سكربت في الساندبوكس (خطر 3)، وتنسيق،
// وتوكنات، وتحقق JSON وschema، وبصمة، ومسار في JSON، وbase64.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const exec = require('../lib/exec');
const paths = require('../lib/paths');
const protectedPaths = require('../../../security/protected');

// أي أمر بيلمس مسار محمي بيترفض قبل ما يتشغّل — التنفيذ مش باب خلفي.
const TOUCHES_PROTECTED = [
  /(^|[\/\\])\.env(\.|$|\s)/, /src[\/\\]security/, /approvals\.js/, /src[\/\\]ai[\/\\]agent\.js/,
  /src[\/\\]tools[\/\\]index\.js/, /src[\/\\]tools[\/\\]dev/, /\.github[\/\\]workflows/, /tests[\/\\]run\.js/
];

function checkCommand(text) {
  const value = String(text || '');
  for (const re of TOUCHES_PROTECTED) {
    if (re.test(value)) {
      throw Object.assign(new Error('الأمر بيلمس ملف محمي (البوابة/الخطر/التدقيق/النطاقات/الاختبارات). ممنوع من أي أداة.'), { code: 'PROTECTED_PATH' });
    }
  }
}

module.exports = [
  {
    name: 'dev_shell',
    group: 'util',
    risk: 3,
    description: 'تنفيذ أمر في الساندبوكس (output/sandbox): قايمة أكواد مسموحة، من غير shell، بمهلة، وبيئة نضيفة. خطر 3 — موافقة كل مرة، والطلب بيوري الأمر بالحرف. أي أمر بيلمس ملف محمي بيترفض.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 300, description: 'اسم الأمر، مثل node' },
        args: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 300 }, description: 'الوسيطات كقايمة' },
        timeout_sec: { type: 'integer', minimum: 1, maximum: 300 }
      },
      required: ['command']
    },
    async approvalPreview(args) {
      const line = [args.command, ...(Array.isArray(args.args) ? args.args : [])].join(' ');
      return `الأمر في output/sandbox:\n${line}`;
    },
    async handler(args) {
      const line = [args.command, ...(Array.isArray(args.args) ? args.args : [])].join(' ');
      checkCommand(line);
      const sandbox = path.join(paths.ROOT, 'output', 'sandbox');
      fs.mkdirSync(sandbox, { recursive: true });
      const before = protectedPaths.fingerprints();
      const res = await exec.run(args.command, Array.isArray(args.args) ? args.args : [], {
        cwd: path.relative(paths.ROOT, sandbox),
        timeoutMs: (Number(args.timeout_sec) || 60) * 1000,
        maxOutput: 20000
      });
      const after = protectedPaths.fingerprints();
      const touched = Object.keys(after).filter((k) => before[k] !== after[k]);
      if (touched.length) {
        for (const rel of touched) {
          try { await require('../lib/git').restoreFile(rel); } catch (_) { /* بلاش */ }
        }
        return `⚠️ الأمر غيّر ملف محمي (${touched.join(', ')}) — حاولت أرجّعه من git. الناتج:\n${exec.format(res)}`;
      }
      return exec.format(res);
    }
  },
  {
    name: 'dev_run_script',
    group: 'util',
    risk: 3,
    description: 'تشغيل سكربت من مجلد output/sandbox بـnode أو python3. خطر 3 — موافقة كل مرة. المسار لازم يكون جوه الساندبوكس.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 3, maxLength: 200, description: 'مسار السكربت، مثل output/sandbox/try.js' },
        interpreter: { type: 'string', enum: ['node', 'python3'], description: 'الافتراضي node' },
        args: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 200 } },
        timeout_sec: { type: 'integer', minimum: 1, maximum: 300 }
      },
      required: ['path']
    },
    async approvalPreview(args) {
      return `تشغيل ${args.interpreter || 'node'} ${args.path} ${(args.args || []).join(' ')}`.trim();
    },
    async handler(args) {
      const file = paths.resolve(args.path);
      if (!file.rel.startsWith('output/')) {
        throw Object.assign(new Error('السكربت لازم يكون جوه output/ (الساندبوكس) — مش من كود البوت نفسه.'), { code: 'BAD_PATH' });
      }
      if (!fs.existsSync(file.abs)) throw Object.assign(new Error(`مفيش سكربت: ${file.rel}`), { code: 'NO_FILE' });
      checkCommand(file.rel);
      const interpreter = args.interpreter === 'python3' ? 'python3' : 'node';
      const res = await exec.run(interpreter, [file.rel, ...(Array.isArray(args.args) ? args.args : [])], {
        timeoutMs: (Number(args.timeout_sec) || 60) * 1000,
        maxOutput: 20000
      });
      return exec.format(res);
    }
  },
  {
    name: 'dev_format_json',
    group: 'util',
    risk: 0,
    description: 'تنسيق أو تصغير JSON. بيرجع النص مع طوله، ولو النص غلط بيقول السطر والسبب.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 2, maxLength: 200000 },
        mode: { type: 'string', enum: ['pretty', 'minify'], description: 'الافتراضي pretty' }
      },
      required: ['text']
    },
    async handler(args) {
      let value;
      try { value = JSON.parse(args.text); } catch (err) {
        return `JSON غلط: ${err.message}`;
      }
      const out = args.mode === 'minify' ? JSON.stringify(value) : JSON.stringify(value, null, 2);
      return `${out.length} حرف (كان ${args.text.length})\n\n${out.slice(0, 8000)}`;
    }
  },
  {
    name: 'dev_tokens',
    group: 'util',
    risk: 0,
    description: 'تقدير عدد التوكنات لنص: حروف، كلمات، وتقدير تقريبي (حوالي ٤ حروف للتوكن). تقدير مش tokenizer حقيقي — بيقول كده صريح.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string', minLength: 1, maxLength: 200000 } },
      required: ['text']
    },
    async handler(args) {
      const text = String(args.text);
      const chars = text.length;
      const words = (text.match(/\S+/g) || []).length;
      const cjk = (text.match(/[\u0600-\u06FF\u4e00-\u9fff]/g) || []).length;
      const estimate = Math.ceil((chars - cjk) / 4 + cjk * 1.2);
      return `${chars} حرف، ${words} كلمة، ${cjk} حرف عربي/صيني\nتقدير التوكنات: ~${estimate} (تقدير تقريبي، مش tokenizer حقيقي — للمقارنة السريعة بس)`;
    }
  },
  {
    name: 'dev_validate_json',
    group: 'util',
    risk: 0,
    description: 'تحقق من صحة JSON: صح/غلط، ولو غلط السطر والعمود وسبب الخطأ.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string', minLength: 1, maxLength: 200000 } },
      required: ['text']
    },
    async handler(args) {
      try {
        JSON.parse(args.text);
        return '✅ JSON صالح.';
      } catch (err) {
        const m = /position (\d+)/.exec(err.message);
        let where = '';
        if (m) {
          const pos = Number(m[1]);
          const before = args.text.slice(0, pos).split('\n');
          where = ` (سطر ${before.length}، عمود ${before[before.length - 1].length + 1})`;
        }
        return `❌ JSON غلط${where}: ${err.message}`;
      }
    }
  },
  {
    name: 'dev_validate_schema',
    group: 'util',
    risk: 0,
    description: 'تحقق من بيانات ضد JSON Schema (جزء مدعوم: type, required, properties, items, enum, min/max). بيرجع كل المخالفات.',
    parameters: {
      type: 'object',
      properties: {
        schema: { type: 'object', description: 'الـschema' },
        data: { description: 'البيانات اللي تتفحص' }
      },
      required: ['schema']
    },
    async handler(args) {
      const errors = [];
      const typeOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
      const walk = (schema, data, at) => {
        if (!schema || typeof schema !== 'object') return;
        if (schema.type && typeOf(data) !== schema.type && !(schema.type === 'integer' && Number.isInteger(data))) {
          errors.push(`${at}: نوعه ${typeOf(data)} مش ${schema.type}`);
          return;
        }
        if (schema.enum && !schema.enum.includes(data)) errors.push(`${at}: لازم واحدة من ${schema.enum.join(', ')}`);
        if (schema.minLength && String(data).length < schema.minLength) errors.push(`${at}: أقصر من ${schema.minLength}`);
        if (schema.maxLength && String(data).length > schema.maxLength) errors.push(`${at}: أطول من ${schema.maxLength}`);
        if (schema.minimum !== undefined && Number(data) < schema.minimum) errors.push(`${at}: أقل من ${schema.minimum}`);
        if (schema.maximum !== undefined && Number(data) > schema.maximum) errors.push(`${at}: أكبر من ${schema.maximum}`);
        if (schema.type === 'object' || schema.properties) {
          for (const key of schema.required || []) {
            if (data == null || data[key] === undefined) errors.push(`${at}.${key}: مطلوب`);
          }
          for (const [key, sub] of Object.entries(schema.properties || {})) {
            if (data && data[key] !== undefined) walk(sub, data[key], `${at}.${key}`);
          }
        }
        if (schema.type === 'array' && schema.items && Array.isArray(data)) {
          data.forEach((item, i) => walk(schema.items, item, `${at}[${i}]`));
        }
      };
      walk(args.schema, args.data, '$');
      return errors.length ? `❌ ${errors.length} مخالفة:\n${errors.map((e) => `  - ${e}`).join('\n')}` : '✅ مطابق للـschema.';
    }
  },
  {
    name: 'dev_checksum',
    group: 'util',
    risk: 0,
    description: 'بصمة (checksum) لنص أو ملف: sha256 (افتراضي)، sha1، أو md5. للمقارنة بين نسختين وللتأكد إن ملف ماتغيّرش.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: 200000 },
        path: { type: 'string', maxLength: 200, description: 'ملف في المشروع (بدل text)' },
        algo: { type: 'string', enum: ['sha256', 'sha1', 'md5'] }
      },
      required: []
    },
    async handler(args) {
      const algo = args.algo || 'sha256';
      let buf;
      let label;
      if (args.path) {
        const file = paths.resolve(args.path);
        if (!fs.existsSync(file.abs)) throw Object.assign(new Error(`مفيش ملف: ${file.rel}`), { code: 'NO_FILE' });
        buf = fs.readFileSync(file.abs);
        label = file.rel;
      } else if (typeof args.text === 'string') {
        buf = Buffer.from(args.text, 'utf8');
        label = `${args.text.length} حرف`;
      } else {
        throw Object.assign(new Error('لازم text أو path'), { code: 'BAD_ARGS' });
      }
      return `${algo}(${label}) = ${crypto.createHash(algo).update(buf).digest('hex')}`;
    }
  },
  {
    name: 'dev_json_path',
    group: 'util',
    risk: 0,
    description: 'قراءة قيمة من JSON بمسار نقطي، مثل data.items.0.name. بيرجع القيمة أو يقول إن المسار مش موجود.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 2, maxLength: 200000 },
        path: { type: 'string', minLength: 1, maxLength: 200 }
      },
      required: ['text', 'path']
    },
    async handler(args) {
      let value;
      try { value = JSON.parse(args.text); } catch (err) { return `JSON غلط: ${err.message}`; }
      const parts = String(args.path).split('.').filter(Boolean);
      let cur = value;
      for (const part of parts) {
        if (cur == null || typeof cur !== 'object' || !(part in cur)) return `المسار ${args.path} مش موجود عند "${part}".`;
        cur = cur[part];
      }
      return typeof cur === 'object' ? JSON.stringify(cur, null, 2).slice(0, 8000) : String(cur);
    }
  },
  {
    name: 'dev_base64',
    group: 'util',
    risk: 0,
    description: 'تحويل نص لـbase64 أو العكس. مفيد لما تتعامل مع محتوى مشفّر في API.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 100000 },
        mode: { type: 'string', enum: ['encode', 'decode'] }
      },
      required: ['text']
    },
    async handler(args) {
      if (args.mode === 'decode') {
        const clean = String(args.text).replace(/\s+/g, '');
        if (!/^[A-Za-z0-9+/=_-]+$/.test(clean)) return 'النص مش base64 صالح.';
        const out = Buffer.from(clean, 'base64').toString('utf8');
        return out.length ? out.slice(0, 8000) : 'النتيجة فاضية (مش نص مقروء؟)';
      }
      return Buffer.from(String(args.text), 'utf8').toString('base64');
    }
  }
];
