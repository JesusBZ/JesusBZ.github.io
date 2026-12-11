const MAX_ERRORS = 60;

function matchesJsonType(val, typeName) {
  switch (typeName) {
    case 'null': return val === null;
    case 'boolean': return typeof val === 'boolean';
    case 'integer': return typeof val === 'number' && Number.isInteger(val);
    case 'number': return typeof val === 'number' && Number.isFinite(val);
    case 'string': return typeof val === 'string';
    case 'array': return Array.isArray(val);
    case 'object': return typeof val === 'object' && val !== null && !Array.isArray(val);
    default: return true;
  }
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object') {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function pushError(errors, msg) {
  if (errors.length < MAX_ERRORS) errors.push(msg);
}

function validateNode(data, schema, path, errors) {
  if (!schema || typeof schema !== 'object' || errors.length >= MAX_ERRORS) return;

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowed.some((t) => matchesJsonType(data, t))) {
      pushError(errors, `${path}: expected type ${allowed.join('|')}, got ${data === null ? 'null' : (Array.isArray(data) ? 'array' : typeof data)}`);
      return;
    }
  }

  if (Object.prototype.hasOwnProperty.call(schema, 'const')) {
    if (!deepEqual(data, schema.const)) {
      pushError(errors, `${path}: expected const ${JSON.stringify(schema.const)}`);
    }
  }

  if (Array.isArray(schema.enum)) {
    if (!schema.enum.some((opt) => deepEqual(data, opt))) {
      pushError(errors, `${path}: value ${JSON.stringify(data)} not in enum`);
    }
  }

  if (typeof data === 'string') {
    if (typeof schema.minLength === 'number' && data.length < schema.minLength) {
      pushError(errors, `${path}: string length ${data.length} < minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === 'number' && data.length > schema.maxLength) {
      pushError(errors, `${path}: string length ${data.length} > maxLength ${schema.maxLength}`);
    }
    if (typeof schema.pattern === 'string') {
      const rx = new RegExp(schema.pattern);
      if (!rx.test(data)) {
        pushError(errors, `${path}: string ${JSON.stringify(data)} does not match ${schema.pattern}`);
      }
    }
  }

  if (typeof data === 'number') {
    if (typeof schema.minimum === 'number' && data < schema.minimum) {
      pushError(errors, `${path}: number ${data} < minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === 'number' && data > schema.maximum) {
      pushError(errors, `${path}: number ${data} > maximum ${schema.maximum}`);
    }
    if (typeof schema.exclusiveMinimum === 'number' && data <= schema.exclusiveMinimum) {
      pushError(errors, `${path}: number ${data} <= exclusiveMinimum ${schema.exclusiveMinimum}`);
    }
    if (typeof schema.exclusiveMaximum === 'number' && data >= schema.exclusiveMaximum) {
      pushError(errors, `${path}: number ${data} >= exclusiveMaximum ${schema.exclusiveMaximum}`);
    }
  }

  if (Array.isArray(data)) {
    if (typeof schema.minItems === 'number' && data.length < schema.minItems) {
      pushError(errors, `${path}: array length ${data.length} < minItems ${schema.minItems}`);
    }
    if (typeof schema.maxItems === 'number' && data.length > schema.maxItems) {
      pushError(errors, `${path}: array length ${data.length} > maxItems ${schema.maxItems}`);
    }
    if (schema.items && typeof schema.items === 'object') {
      for (let i = 0; i < data.length && errors.length < MAX_ERRORS; i += 1) {
        validateNode(data[i], schema.items, `${path}[${i}]`, errors);
      }
    }
  }

  if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(data, reqKey)) {
          pushError(errors, `${path}: missing required property "${reqKey}"`);
        }
      }
    }

    const props = schema.properties || {};
    for (const [key, propSchema] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(data, key)) {
        validateNode(data[key], propSchema, `${path}.${key}`, errors);
      }
    }

    if (schema.additionalProperties === false) {
      for (const key of Object.keys(data)) {
        if (!Object.prototype.hasOwnProperty.call(props, key)) {
          pushError(errors, `${path}: unexpected additional property "${key}"`);
        }
      }
    }
  }
}

export function validateJsonSchema(data, schema, path = '$') {
  const errors = [];
  validateNode(data, schema, path, errors);
  return { valid: errors.length === 0, errors };
}

export function validateDatasetSnapshot(snapshot, schema) {
  const schemaRes = validateJsonSchema(snapshot, schema, '$');
  const errors = schemaRes.errors.slice();
  let reconciledRows = 0;

  if (!snapshot || typeof snapshot !== 'object') {
    return { valid: false, errors, reconciledRows: 0 };
  }

  if (snapshot.simulated !== true) {
    pushError(errors, '$.simulated: must be boolean true for synthetic datasets');
  }

  const rows = Array.isArray(snapshot.rows) ? snapshot.rows : [];
  if (snapshot.rowCount !== rows.length) {
    pushError(errors, `$.rowCount: declared ${snapshot.rowCount} differs from rows.length (${rows.length})`);
  }

  const sums = { revReal: 0, revBudget: 0, cogsReal: 0, opexReal: 0, ebitdaReal: 0, fcfReal: 0 };
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r || typeof r !== 'object') continue;

    sums.revReal += Number(r.revReal) || 0;
    sums.revBudget += Number(r.revBudget) || 0;
    sums.cogsReal += Number(r.cogsReal) || 0;
    sums.opexReal += Number(r.opexReal) || 0;
    sums.ebitdaReal += Number(r.ebitdaReal) || 0;
    sums.fcfReal += Number(r.fcfReal) || 0;

    let rowOk = true;
    const ebitdaCalc = r.revReal - r.cogsReal - r.opexReal;
    if (!Number.isFinite(ebitdaCalc) || Math.abs(ebitdaCalc - r.ebitdaReal) > 1e-4) {
      rowOk = false;
      pushError(errors, `$.rows[${i}]: EBITDA identity failed (${ebitdaCalc} vs ${r.ebitdaReal})`);
    }
    const fcfCalc = r.ebitdaReal - r.taxCapex;
    if (!Number.isFinite(fcfCalc) || Math.abs(fcfCalc - r.fcfReal) > 1e-4) {
      rowOk = false;
      pushError(errors, `$.rows[${i}]: FCF identity failed (${fcfCalc} vs ${r.fcfReal})`);
    }

    const ymMatch = /^(\d{4})-(\d{2})$/.exec(String(r.ym || ''));
    if (!ymMatch) {
      rowOk = false;
      pushError(errors, `$.rows[${i}].ym: invalid period "${r.ym}"`);
    } else {
      const yr = Number(ymMatch[1]);
      const mo = Number(ymMatch[2]);
      const expFiscalMonth = ((mo + 10) % 12) + 1;
      const expFy = `FY${yr + (mo >= 2 ? 1 : 0)}`;
      if (r.fiscalMonth < 1 || r.fiscalMonth > 12 || r.fiscalMonth !== expFiscalMonth) {
        rowOk = false;
        pushError(errors, `$.rows[${i}].fiscalMonth: expected ${expFiscalMonth}, got ${r.fiscalMonth}`);
      }
      if (r.year !== expFy) {
        rowOk = false;
        pushError(errors, `$.rows[${i}].year: expected ${expFy}, got ${r.year}`);
      }
    }

    if (rowOk) reconciledRows += 1;
  }

  if (snapshot.summary && typeof snapshot.summary === 'object') {
    for (const [k, sumVal] of Object.entries(sums)) {
      const decl = snapshot.summary[k];
      if (!Number.isFinite(decl) || Math.abs(decl - sumVal) > Math.max(1e-2, 1e-7 * Math.abs(sumVal))) {
        pushError(errors, `$.summary.${k}: declared ${decl} differs from row sum ${sumVal}`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    reconciledRows
  };
}
