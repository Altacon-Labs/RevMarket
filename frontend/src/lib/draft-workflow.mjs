// Pure helpers for the reviewed-draft creator workflow.
// Backend validation remains authoritative; these helpers provide immediate,
// field-specific feedback and keep UTC handling consistent in the client.

import {WITHDRAWAL_VS_MODERATION_COPY} from '../../../shared/lifecycle-moderation.mjs';

const SECONDS_PER_DAY = 86400;

export async function fetchRulesDigest(draftId, apiBase = '/api') {
  const res = await fetch(`${apiBase}/drafts/${draftId}/rules-digest`, {
    credentials: 'include',
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Failed to fetch rules digest (${res.status})`);
  }
  return res.json();
}

export function toUtcInput(seconds) {
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return '';
  return new Date(seconds * 1000).toISOString().slice(0, 16);
}

export function parseUtcInput(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)
    ? `${value}:00Z`
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)
      ? `${value}Z`
      : null;
  if (!normalized) return null;
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z$/.exec(normalized);
  if (!parts) return null;
  const [, year, month, day, hour, minute, second = '00'] = parts;
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() + 1 !== Number(month) ||
    date.getUTCDate() !== Number(day) ||
    date.getUTCHours() !== Number(hour) ||
    date.getUTCMinutes() !== Number(minute) ||
    date.getUTCSeconds() !== Number(second)
  ) {
    return null;
  }
  const seconds = Math.floor(parsed / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

export function defaultCloseInput(nowSeconds = Math.floor(Date.now() / 1000)) {
  return toUtcInput(nowSeconds + 7 * SECONDS_PER_DAY);
}

// Saving an incomplete proposal only needs parseable UTC inputs. Full review
// requirements are checked by the backend when the saved revision is submitted.
export function validateDraftSave(form = {}) {
  const errors = {};
  if (parseUtcInput(form.tradingClose) === null) {
    errors.tradingClose = 'Enter a valid UTC trading close.';
  }
  if (form.observationTime && parseUtcInput(form.observationTime) === null) {
    errors.observationTime = 'Enter a valid UTC observation time.';
  }
  if (form.resolutionDeadline && parseUtcInput(form.resolutionDeadline) === null) {
    errors.resolutionDeadline = 'Enter a valid UTC resolution deadline.';
  }
  return errors;
}

export function validateDraftTiming(fields, nowSeconds = Math.floor(Date.now() / 1000)) {
  const errors = {};
  const close = fields.tradingClose;
  const observation = fields.observationTime;
  const deadline = fields.resolutionDeadline;

  if (close === null || !Number.isSafeInteger(close) || close <= nowSeconds) {
    errors.tradingClose = 'Trading close must be a valid UTC time in the future.';
  }
  if (observation !== null && (!Number.isSafeInteger(observation) || observation <= 0)) {
    errors.observationTime = 'Observation time must be a valid UTC timestamp.';
  } else if (observation !== null && close !== null && observation < close) {
    errors.observationTime = 'Observation time must be at or after trading close.';
  }
  if (deadline === null || !Number.isSafeInteger(deadline) || deadline <= 0) {
    errors.resolutionDeadline = 'Resolution deadline is required.';
  } else if (close !== null && deadline <= close) {
    errors.resolutionDeadline = 'Resolution deadline must be strictly after trading close.';
  } else if (observation !== null && deadline < observation) {
    errors.resolutionDeadline = 'Resolution deadline must be at or after observation time.';
  }
  return errors;
}

export function parseSources(value) {
  if (typeof value !== 'string') return [];
  return value
    .split('\n')
    .map(source => source.trim())
    .filter(Boolean);
}

export function sourcesToTextarea(sources) {
  return Array.isArray(sources)
    ? sources.filter(source => typeof source === 'string').join('\n')
    : '';
}

const FIELD_ALIASES = {
  trading_close: 'tradingClose',
  observation_time: 'observationTime',
  resolution_deadline: 'resolutionDeadline',
  yes_rule: 'yesRule',
  no_rule: 'noRule',
  equality_rule: 'equalityRule',
  fallback_rule: 'fallbackRule',
  unavailable_data_rule: 'unavailableDataRule',
  policy_version: 'policyVersion',
  implementation_version: 'implementationVersion',
  fee_bps: 'feeBps',
};

function normalizeFieldMessage(value) {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value.map(normalizeFieldMessage).filter(Boolean).join(' ');
  }
  if (value && typeof value === 'object') {
    return normalizeFieldMessage(value.message ?? value.error ?? value.msg ?? '');
  }
  return '';
}

function normalizeFieldMap(map) {
  const normalized = {};
  if (!map || typeof map !== 'object' || Array.isArray(map)) return normalized;
  for (const [key, value] of Object.entries(map)) {
    const message = normalizeFieldMessage(value);
    if (message) normalized[FIELD_ALIASES[key] || key] = message;
  }
  return normalized;
}

export function draftFieldErrors(error) {
  const body = error?.body && typeof error.body === 'object' && !Array.isArray(error.body)
    ? error.body
    : {};
  const fields = body.fields ?? error?.fields;
  if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
    return normalizeFieldMap(fields);
  }
  const errors = body.errors ?? error?.errors;
  if (Array.isArray(errors)) {
    const normalized = {};
    for (const entry of errors) {
      if (!entry || typeof entry !== 'object') continue;
      const key = entry.field || entry.path || entry.rule;
      const message = normalizeFieldMessage(entry.message ?? entry.error ?? entry.msg ?? entry);
      if (key && message) normalized[FIELD_ALIASES[key] || key] = message;
    }
    return normalized;
  }
  if (errors && typeof errors === 'object') {
    return normalizeFieldMap(errors);
  }
  const ruleErrors = body.rules ?? error?.rules;
  if (ruleErrors && typeof ruleErrors === 'object' && !Array.isArray(ruleErrors)) {
    return normalizeFieldMap(ruleErrors);
  }
  return {};
}

// Backend draft save validation currently returns a single explicit message
// without a structured `fields` object. Map that message to the field it names
// so the creator can see which input/rule failed.
export function inferDraftFieldErrors(message) {
  if (typeof message !== 'string' || message.trim() === '') return {};
  const rules = [
    ['question', /\bquestion\b/i],
    ['yesRule', /\b(yesRule|yes_rule|yes resolution)\b/i],
    ['noRule', /\b(noRule|no_rule|no resolution)\b/i],
    ['equalityRule', /\b(equalityRule|equality_rule|equality rule)\b/i],
    ['unavailableDataRule', /\b(unavailableDataRule|unavailable_data_rule|unavailable[- ]data)\b/i],
    ['observationTime', /\b(observationTime|observation_time|observation time)\b/i],
    ['resolutionDeadline', /\b(resolutionDeadline|resolution_deadline|resolution deadline)\b/i],
    ['tradingClose', /\b(tradingClose|trading_close|trading close)\b/i],
    ['sources', /\bsources?\b/i],
    ['collateral', /\bcollateral\b/i],
    ['feeBps', /\b(feeBps|fee_bps|fee basis points)\b/i],
  ];
  const fields = {};
  for (const [field, pattern] of rules) {
    if (pattern.test(message)) fields[field] = message.trim();
  }
  return fields;
}

// Classify a failed draft save so the UI can keep all creator inputs intact,
// show field/rule errors for invalid input, and show a separate reload/compare
// notice for stale-revision conflicts.
export function classifyDraftSaveError(error = {}) {
  const status = Number(error?.status) || 0;
  const body = error?.body && typeof error.body === 'object' && !Array.isArray(error.body)
    ? error.body
    : {};
  const code = body.code || error?.code;
  const message = body.error || error?.message || 'The proposal could not be saved.';

  if (status === 409 && code === 'revision_conflict') {
    return {
      kind: 'conflict',
      status,
      code,
      fields: {},
      fieldNames: [],
      conflict: {
        currentRevisionId: body.currentRevisionId ?? error?.currentRevisionId ?? null,
        currentRevisionNumber: body.currentRevisionNumber ?? error?.currentRevisionNumber ?? null,
      },
      message,
    };
  }

  if (status === 400 || status === 422) {
    let fields = draftFieldErrors(error);
    if (Object.keys(fields).length === 0) {
      fields = inferDraftFieldErrors(message);
    }
    return {
      kind: 'validation',
      status,
      code,
      fields,
      fieldNames: Object.keys(fields),
      conflict: null,
      message,
    };
  }

  return {
    kind: 'error',
    status,
    code,
    fields: draftFieldErrors(error),
    fieldNames: Object.keys(draftFieldErrors(error)),
    conflict: null,
    message,
  };
}

export function getDraftActionAvailability(status) {
  switch (status) {
    case 'submitted':
      return {
        canSave: false,
        canSubmit: false,
        canWithdraw: true,
        reason: 'This unpublished proposal is submitted. Withdraw it to return to draft before editing or resubmitting (this does not affect any on-chain market).',
      };
    case 'approved':
      return {
        canSave: false,
        canSubmit: false,
        canWithdraw: true,
        reason: 'This unpublished proposal is approved. Withdraw it before making a new revision; any pending publication intent will be invalidated.',
      };
    case 'confirmed':
    case 'deployed':
      return {
        canSave: false,
        canSubmit: false,
        canWithdraw: false,
        reason: WITHDRAWAL_VS_MODERATION_COPY.deployedWithdrawalBlocked,
      };
    case 'rejected':
      return {
        canSave: false,
        canSubmit: false,
        canWithdraw: false,
        reason: 'This proposal was rejected and cannot be resubmitted.',
      };
    case 'changes_requested':
      return {
        canSave: true,
        canSubmit: true,
        canWithdraw: false,
        reason: 'Edit the requested changes, save, then resubmit for review.',
      };
    case 'draft':
    case undefined:
    case null:
      return {canSave: true, canSubmit: true, canWithdraw: false, reason: ''};
    default:
      return {canSave: false, canSubmit: false, canWithdraw: false, reason: 'This proposal status does not allow changes.'};
  }
}

export function formFromDraftRevision(revision = {}) {
  // GET /api/drafts/:id returns camelCase columns; older fixtures/tests may use
  // the snake_case database names. Accept both so a reloaded draft is identical.
  const value = (...names) => names.map(name => revision?.[name]).find(candidate => candidate !== undefined);
  let sources = [];
  try {
    const parsed = JSON.parse(value('sourcesJson', 'sources_json') || '[]');
    if (Array.isArray(parsed)) sources = parsed.filter(source => typeof source === 'string');
  } catch {
    sources = [];
  }
  let metadata = {};
  try {
    const parsed = JSON.parse(value('metadataJson', 'metadata_json') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed;
  } catch {
    metadata = {};
  }
  return {
    question: value('question') || '',
    category: value('category') || 'General',
    tradingClose: toUtcInput(value('tradingClose', 'trading_close')),
    observationTime: toUtcInput(value('observationTime', 'observation_time')),
    resolutionDeadline: toUtcInput(value('resolutionDeadline', 'resolution_deadline')),
    yesRule: value('yesRule', 'yes_rule') || '',
    noRule: value('noRule', 'no_rule') || '',
    equalityRule: value('equalityRule', 'equality_rule') || '',
    sources: sourcesToTextarea(sources),
    fallbackRule: value('fallbackRule', 'fallback_rule') || '',
    unavailableDataRule: value('unavailableDataRule', 'unavailable_data_rule') || '',
    resolver: value('resolver') || '',
    policyVersion: value('policyVersion', 'policy_version') || '',
    implementationVersion: value('implementationVersion', 'implementation_version') || '',
    description: typeof metadata.description === 'string' ? metadata.description : '',
    kind: typeof metadata.kind === 'string' ? metadata.kind : '',
    metadata,
  };
}

export function buildDraftPayload(form, {collateral, nowSeconds = Math.floor(Date.now() / 1000)} = {}) {
  const tradingClose = parseUtcInput(form.tradingClose);
  const observationTime = parseUtcInput(form.observationTime);
  const resolutionDeadline = parseUtcInput(form.resolutionDeadline);
  const metadata = (form.metadata && typeof form.metadata === 'object' && !Array.isArray(form.metadata))
    ? {...form.metadata}
    : {};
  if (form.description !== undefined) metadata.description = (form.description || '').trim();
  if (form.kind !== undefined && form.kind !== '') metadata.kind = form.kind;
  const payload = {
    question: (form.question || '').trim(),
    category: (form.category || 'General').trim() || 'General',
    tradingClose,
    observationTime,
    resolutionDeadline,
    yesRule: (form.yesRule || '').trim(),
    noRule: (form.noRule || '').trim(),
    equalityRule: (form.equalityRule || '').trim(),
    sources: parseSources(form.sources),
    fallbackRule: (form.fallbackRule || '').trim(),
    unavailableDataRule: (form.unavailableDataRule || '').trim(),
    collateral,
    resolver: (form.resolver || '').trim(),
    policyVersion: (form.policyVersion || '').trim(),
    implementationVersion: (form.implementationVersion || '').trim(),
    metadata,
    origin: form.origin || 'manual',
  };
  const timingErrors = validateDraftTiming(
    {tradingClose, observationTime, resolutionDeadline},
    nowSeconds,
  );
  return {payload, timingErrors};
}
