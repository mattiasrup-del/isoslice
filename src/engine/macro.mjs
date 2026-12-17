// Interpreter for the custom G-code macro language used by OrcaSlicer / PrusaSlicer printer profiles.
// Supports: [var] and [var_N] legacy placeholders, {expr}, {if}/{elsif}/{else}/{endif},
// {local x = ...}, {global x = ...}, arrays with [i], strings, arithmetic, comparisons,
// regex match (=~ /re/, !~), and/or/not, and the functions used in the bundled profiles.

const FUNCS = {
  min: (a, b) => Math.min(num(a), num(b)),
  max: (a, b) => Math.max(num(a), num(b)),
  int: a => Math.trunc(num(a)),
  round: a => Math.round(num(a)),
  ceil: a => Math.ceil(num(a)),
  floor: a => Math.floor(num(a)),
  abs: a => Math.abs(num(a)),
  sqrt: a => Math.sqrt(num(a)),
  digits: (a, n = 0, d = 0) => num(a).toFixed(num(d)).padStart(num(n), ' '),
  zdigits: (a, n = 0, d = 0) => { const s = num(a).toFixed(num(d)); return (s.startsWith('-') ? '-' : '') + s.replace('-', '').padStart(num(n) - (s.startsWith('-') ? 1 : 0), '0'); },
  is_nil: a => a === null || a === undefined || a === 'nil',
  one_of: (a, ...opts) => opts.some(o => (o instanceof RegExp ? o.test(String(a)) : String(o) === String(a))),
  random: (a, b) => { const lo = num(a), hi = num(b); return Number.isInteger(lo) && Number.isInteger(hi) ? lo + Math.floor(Math.random() * (hi - lo + 1)) : lo + Math.random() * (hi - lo); },
  size: a => (Array.isArray(a) ? a.length : String(a).length),
  empty: a => (Array.isArray(a) ? a.length === 0 : String(a ?? '') === ''),
  interpolate_table: (x, ...pts) => {
    const P = pts.map(p => (Array.isArray(p) ? p.map(num) : String(p).replace(/[()]/g, '').split(',').map(Number)));
    x = num(x); if (!P.length) return 0; if (x <= P[0][0]) return P[0][1];
    for (let i = 1; i < P.length; i++) if (x <= P[i][0]) { const [x0, y0] = P[i - 1], [x1, y1] = P[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
    return P[P.length - 1][1];
  },
};

function num(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (Array.isArray(v)) return num(v[0]);
  const n = parseFloat(String(v).replace('%', ''));
  return Number.isFinite(n) ? n : 0;
}
function truthy(v) {
  if (Array.isArray(v)) return v.length > 0 && truthy(v[0]);
  if (typeof v === 'string') return v !== '' && v !== '0' && v.toLowerCase() !== 'false' && v !== 'nil';
  return !!v;
}
// Profile values arrive as strings; make numbers and bools usable while keeping text intact.
export function coerce(v) {
  if (Array.isArray(v)) return v.map(coerce);
  if (typeof v !== 'string') return v;
  if (/^-?(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(v.trim())) return parseFloat(v);
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

/* ---------- expression tokenizer + Pratt parser ---------- */
function tokenize(src) {
  const t = []; let i = 0;
  const isId = c => /[A-Za-z0-9_]/.test(c);
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"' || c === "'") { let j = i + 1, s = ''; while (j < src.length && src[j] !== c) { if (src[j] === '\\' && j + 1 < src.length) { const e = src[++j]; s += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e; j++; continue; } s += src[j++]; } t.push({ k: 'str', v: s }); i = j + 1; continue; }
    if (c === '/' && t.length && (t[t.length - 1].v === '=~' || t[t.length - 1].v === '!~' || t[t.length - 1].v === ',' || t[t.length - 1].v === '(')) {
      let j = i + 1, s = ''; while (j < src.length && src[j] !== '/') { if (src[j] === '\\') { s += src[j] + src[j + 1]; j += 2; continue; } s += src[j++]; }
      t.push({ k: 're', v: new RegExp(s) }); i = j + 1; continue;
    }
    if (/[0-9.]/.test(c) && (c !== '.' || /[0-9]/.test(src[i + 1] || ''))) { let j = i; while (j < src.length && /[0-9.eE]/.test(src[j])) { if (/[eE]/.test(src[j]) && src[j + 1] === '-') j++; j++; } t.push({ k: 'num', v: parseFloat(src.slice(i, j)) }); i = j; continue; }
    if (/[A-Za-z_]/.test(c)) { let j = i; while (j < src.length && isId(src[j])) j++; t.push({ k: 'id', v: src.slice(i, j) }); i = j; continue; }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '<>', '&&', '||', '=~', '!~'].includes(two)) { t.push({ k: 'op', v: two }); i += 2; continue; }
    t.push({ k: 'op', v: c }); i++;
  }
  return t;
}
const BIN = { 'or': 1, '||': 1, 'and': 2, '&&': 2, '==': 3, '!=': 3, '<>': 3, '=~': 3, '!~': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };
function parseExpr(tokens) {
  let p = 0;
  const peek = () => tokens[p], next = () => tokens[p++];
  const expect = v => { const t = next(); if (!t || t.v !== v) throw new Error(`expected "${v}"`); };
  function primary() {
    const t = next(); if (!t) throw new Error('unexpected end of expression');
    if (t.k === 'num') return { n: 'lit', v: t.v };
    if (t.k === 'str') return { n: 'lit', v: t.v };
    if (t.k === 're') return { n: 'lit', v: t.v };
    if (t.v === '(') { const e = expr(0); if (peek() && peek().v === ',') { const items = [e]; while (peek() && peek().v === ',') { next(); items.push(expr(0)); } expect(')'); return { n: 'tuple', items }; } expect(')'); return e; }
    if (t.v === '-') return { n: 'neg', a: unary() };
    if (t.v === '+') return unary();
    if (t.v === '!' || t.v === 'not') return { n: 'not', a: unary() };
    if (t.k === 'id') {
      if (t.v === 'true') return { n: 'lit', v: true };
      if (t.v === 'false') return { n: 'lit', v: false };
      if (peek() && peek().v === '(') { next(); const args = []; if (peek().v !== ')') { do { args.push(expr(0)); } while (peek() && peek().v === ',' && next()); } expect(')'); return { n: 'call', f: t.v, args }; }
      let node = { n: 'var', name: t.v };
      if (peek() && peek().v === '[') { next(); const idx = expr(0); expect(']'); node = { n: 'idx', a: node, i: idx }; }
      return node;
    }
    throw new Error(`unexpected "${t.v}"`);
  }
  function unary() { return primary(); }
  function expr(minP) {
    let left = unary();
    for (;;) {
      const t = peek(); if (!t) break;
      const op = t.k === 'id' ? t.v : t.v, pr = BIN[op];
      if (!pr || pr <= minP) break;
      next(); const right = expr(pr); left = { n: 'bin', op, a: left, b: right };
    }
    if (minP === 0 && peek() && peek().v === '?') { next(); const a = expr(0); expect(':'); const b = expr(0); return { n: 'tern', c: left, a, b }; }
    return left;
  }
  const e = expr(0);
  if (p < tokens.length) throw new Error(`unexpected "${tokens[p].v}"`);
  return e;
}

/* ---------- evaluation ---------- */
function evalNode(node, ctx) {
  switch (node.n) {
    case 'lit': return node.v;
    case 'tuple': return node.items.map(i => evalNode(i, ctx));
    case 'tern': return truthy(evalNode(node.c, ctx)) ? evalNode(node.a, ctx) : evalNode(node.b, ctx);
    case 'neg': return -num(evalNode(node.a, ctx));
    case 'not': return !truthy(evalNode(node.a, ctx));
    case 'var': return ctx.get(node.name);
    case 'idx': { const a = evalNode(node.a, ctx), i = num(evalNode(node.i, ctx)); return Array.isArray(a) ? a[Math.min(Math.max(0, i), a.length - 1)] : a; }
    case 'call': {
      const f = FUNCS[node.f]; if (!f) { ctx.warn(`unknown function ${node.f}()`); return 0; }
      return f(...node.args.map(a => { const v = evalNode(a, ctx); return node.f === 'is_nil' || node.f === 'size' || node.f === 'empty' || a.n === 'tuple' ? v : Array.isArray(v) && node.f !== 'one_of' ? v[0] : v; }));
    }
    case 'bin': {
      const op = node.op;
      if (op === 'and' || op === '&&') return truthy(evalNode(node.a, ctx)) && truthy(evalNode(node.b, ctx));
      if (op === 'or' || op === '||') return truthy(evalNode(node.a, ctx)) || truthy(evalNode(node.b, ctx));
      let a = evalNode(node.a, ctx), b = evalNode(node.b, ctx);
      if (Array.isArray(a)) a = a[0]; if (Array.isArray(b)) b = b[0];
      switch (op) {
        case '=~': return b instanceof RegExp ? b.test(String(a ?? '')) : String(a).includes(String(b));
        case '!~': return !(b instanceof RegExp ? b.test(String(a ?? '')) : String(a).includes(String(b)));
        case '==': return typeof a === 'string' || typeof b === 'string' ? String(a) === String(b) : num(a) === num(b);
        case '!=': case '<>': return typeof a === 'string' || typeof b === 'string' ? String(a) !== String(b) : num(a) !== num(b);
        case '<': return num(a) < num(b);
        case '>': return num(a) > num(b);
        case '<=': return num(a) <= num(b);
        case '>=': return num(a) >= num(b);
        case '+': return typeof a === 'string' && !/^-?[\d.]+$/.test(a) || typeof b === 'string' && !/^-?[\d.]+$/.test(b) ? String(a) + String(b) : num(a) + num(b);
        case '-': return num(a) - num(b);
        case '*': return num(a) * num(b);
        case '/': { const d = num(b); return d === 0 ? 0 : num(a) / d; }
        case '%': { const d = num(b); return d === 0 ? 0 : num(a) % d; }
      }
    }
  }
  throw new Error('bad expression node');
}
export function evalExpr(src, vars, warn = () => {}) {
  const ctx = makeCtx(vars, {}, warn);
  return evalNode(parseExpr(tokenize(src)), ctx);
}
function makeCtx(vars, locals, warn) {
  return {
    warn,
    get(name) {
      if (name in locals) return locals[name];
      if (vars[name] !== undefined) return coerce(vars[name]);
      const m = /^(.*)_(\d+)$/.exec(name); if (m && Array.isArray(vars[m[1]])) return coerce(vars[m[1]][+m[2]]);
      warn(`unknown variable ${name}`); return 0;
    },
    locals,
  };
}

/* ---------- template parsing ---------- */
function splitBlocks(src) {
  const out = []; let i = 0, text = '';
  while (i < src.length) {
    const c = src[i];
    if (c === '{') {
      let j = i + 1, depth = 1, q = null;
      while (j < src.length && depth) { const d = src[j]; if (q) { if (d === q) q = null; } else if (d === '"') q = d; else if (d === '{') depth++; else if (d === '}') depth--; j++; }
      if (depth) { text += src.slice(i); break; }
      if (text) out.push({ t: 'text', v: text }), text = '';
      out.push({ t: 'code', v: src.slice(i + 1, j - 1).trim() }); i = j; continue;
    }
    if (c === '[') {
      const m = /^\[([A-Za-z_][A-Za-z0-9_]*)\]/.exec(src.slice(i, i + 80));
      if (m) { if (text) out.push({ t: 'text', v: text }), text = ''; out.push({ t: 'legacy', v: m[1] }); i += m[0].length; continue; }
    }
    text += c; i++;
  }
  if (text) out.push({ t: 'text', v: text });
  return out;
}
function flatten(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.t !== 'code') { out.push(b); continue; }
    const one = /^(if|elsif)\b(?![\s\S]*\bthen\b)/.test(b.v) || /^(else|endif)$/.test(b.v);
    for (const st of one ? [b.v] : splitStatements(b.v, true)) {
      const m = /^(if|elsif)\s+([\s\S]*?)\s+then\b\s*([\s\S]*)$/.exec(st);
      if (m) { out.push({ t: 'code', v: `${m[1]} ${m[2]}` }); if (m[3].trim()) out.push(...flatten([{ t: 'code', v: m[3].trim() }])); continue; }
      const e = /^(else|endif)\b\s*([\s\S]*)$/.exec(st);
      if (e && e[2].trim()) { out.push({ t: 'code', v: e[1] }); out.push(...flatten([{ t: 'code', v: e[2].trim() }])); continue; }
      out.push({ t: 'code', v: st });
    }
  }
  return out;
}
function buildTree(blocks) {
  const root = { kids: [] }, stack = [root];
  for (const b of flatten(blocks)) {
    const top = stack[stack.length - 1];
    if (b.t !== 'code') { top.kids.push(b); continue; }
    const m = /^(if|elsif|else|endif)\b\s*(.*)$/s.exec(b.v);
    if (!m) { top.kids.push(b); continue; }
    if (m[1] === 'if') { const node = { t: 'if', branches: [{ cond: m[2], kids: [] }] }; top.kids.push(node); stack.push(node.branches[0]); stack[stack.length - 1].owner = node; }
    else {
      const br = stack.pop(), node = br.owner; if (!node) throw new Error(`{${m[1]}} without {if}`);
      if (m[1] === 'endif') continue;
      const nb = { cond: m[1] === 'else' ? null : m[2], kids: [], owner: node }; node.branches.push(nb); stack.push(nb);
    }
  }
  if (stack.length !== 1) throw new Error('missing {endif}');
  return root.kids;
}
function splitStatements(code, newlines = false) {
  const out = []; let cur = '', q = null, depth = 0, esc = false;
  for (const c of code) { if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = null; cur += c; continue; } if (c === '"') q = c; if (c === '(' || c === '[') depth++; if (c === ')' || c === ']') depth--; if ((c === ';' || (newlines && c === '\n')) && depth === 0) { out.push(cur); cur = ''; continue; } cur += c; }
  if (cur.trim()) out.push(cur);
  return out.map(s => s.trim()).filter(Boolean);
}

/**
 * Expand a custom G-code template.
 * @param {string} tpl     template text from a profile
 * @param {object} vars    config values and placeholders (strings, numbers or arrays)
 * @param {object} globals persistent {global x = ...} store, shared across templates of one job
 * @returns {{text:string, warnings:string[]}}
 */
export function expand(tpl, vars, globals = {}) {
  const warnings = new Set(), warn = w => warnings.add(w);
  if (!tpl) return { text: '', warnings: [] };
  let tree;
  try { tree = buildTree(splitBlocks(tpl)); } catch (e) { return { text: `; macro error: ${e.message}\n`, warnings: [e.message] }; }
  const locals = Object.create(null), ctx = makeCtx(vars, new Proxy(locals, { has: (o, k) => k in o || k in globals, get: (o, k) => (k in o ? o[k] : globals[k]) }), warn);
  const fmt = v => (typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(+v.toFixed(6))) : typeof v === 'boolean' ? (v ? 'true' : 'false') : Array.isArray(v) ? fmt(v[0]) : String(v ?? ''));
  const run = nodes => {
    let s = '';
    for (const n of nodes) {
      if (n.t === 'text') s += n.v;
      else if (n.t === 'legacy') { const v = ctx.get(n.v); s += fmt(v); }
      else if (n.t === 'if') { for (const br of n.branches) { let ok = true; if (br.cond !== null) { try { ok = truthy(evalNode(parseExpr(tokenize(br.cond)), ctx)); } catch (e) { warn(`${e.message} in {if ${br.cond}}`); ok = false; } } if (ok) { s += run(br.kids); break; } } }
      else for (const st of splitStatements(n.v)) {
        try {
          const m = /^(local|global)?\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[([^\]]+)\])?\s*=(?!=)\s*([\s\S]*)$/.exec(st);
          if (m) {
            const v = evalNode(parseExpr(tokenize(m[4])), ctx), store = m[1] === 'global' || (!m[1] && m[2] in globals) ? globals : locals;
            if (m[3] !== undefined) { const cur = ctx.get(m[2]), a = Array.isArray(cur) ? [...cur] : [cur]; a[num(evalNode(parseExpr(tokenize(m[3])), ctx))] = v; store[m[2]] = a; }
            else store[m[2]] = v;
            continue;
          }
          s += fmt(evalNode(parseExpr(tokenize(st)), ctx));
        } catch (e) { warn(`${e.message} in {${st}}`); }
      }
    }
    return s;
  };
  return { text: run(tree), warnings: [...warnings] };
}
