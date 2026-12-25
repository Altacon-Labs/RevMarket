// Pure helpers for comparing AI suggestions against a saved draft revision
// and applying only explicitly selected fields to create a new revision.

export const AI_SUGGESTION_FIELDS = Object.freeze([
  Object.freeze({
    key: 'question',
    suggestionKey: 'suggestedQuestion',
    label: 'Question',
    kind: 'text',
  }),
  Object.freeze({
    key: 'yesRule',
    suggestionKey: 'suggestedYesRule',
    label: 'YES resolution rule',
    kind: 'text',
  }),
  Object.freeze({
    key: 'noRule',
    suggestionKey: 'suggestedNoRule',
    label: 'NO resolution rule',
    kind: 'text',
  }),
  Object.freeze({
    key: 'sources',
    suggestionKey: 'suggestedSources',
    label: 'Sources',
    kind: 'list',
  }),
]);

function readField(revision, ...names) {
  for (const name of names) {
    if (revision?.[name] !== undefined) return revision[name];
  }
  return undefined;
}

export function normalizeSourcesList(value) {
  if (Array.isArray(value)) {
    return value
      .filter(item => typeof item === 'string')
      .map(item => item.trim())
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed
            .filter(item => typeof item === 'string')
            .map(item => item.trim())
            .filter(Boolean);
        }
      } catch {
        // Fall through to newline-delimited parsing.
      }
    }
    return trimmed
      .split('\n')
      .map(item => item.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function sameList(left, right) {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function parseMetadata(revision) {
  const raw = readField(revision, 'metadataJson', 'metadata_json', 'metadata');
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return {};
    }
  }
  return {};
}

export function extractRevisionComparableFields(revision = {}) {
  return {
    question: normalizeText(readField(revision, 'question')),
    yesRule: normalizeText(readField(revision, 'yesRule', 'yes_rule')),
    noRule: normalizeText(readField(revision, 'noRule', 'no_rule')),
    sources: normalizeSourcesList(readField(revision, 'sourcesJson', 'sources_json', 'sources')),
  };
}

export function buildAiSuggestionDiff(savedRevision, aiResult) {
  const source = aiResult?.sourceRevision;
  if (
    !source ||
    !Number.isSafeInteger(source.draftId) ||
    !Number.isSafeInteger(source.revisionId) ||
    !Number.isSafeInteger(source.revisionNumber) ||
    typeof source.contentHash !== 'string'
  ) {
    const err = new Error('AI suggestion is missing valid source revision metadata.');
    err.code = 'invalid_revision';
    throw err;
  }

  const current = extractRevisionComparableFields(savedRevision || {});
  const suggestions = aiResult?.suggestions || {};

  const fields = AI_SUGGESTION_FIELDS.map(spec => {
    const currentValue = current[spec.key];
    if (spec.kind === 'list') {
      const rawSuggested = suggestions[spec.suggestionKey];
      const suggestedList = Array.isArray(rawSuggested) ? normalizeSourcesList(rawSuggested) : [];
      const hasSuggestion = suggestedList.length > 0;
      const changed = hasSuggestion && !sameList(currentValue, suggestedList);
      return {
        field: spec.key,
        label: spec.label,
        kind: spec.kind,
        currentValue,
        suggestedValue: hasSuggestion ? suggestedList : null,
        hasSuggestion,
        changed,
      };
    }

    const rawSuggested = suggestions[spec.suggestionKey];
    const suggestedText = typeof rawSuggested === 'string' ? rawSuggested.trim() : '';
    const hasSuggestion = suggestedText.length > 0;
    const changed = hasSuggestion && currentValue !== suggestedText;
    return {
      field: spec.key,
      label: spec.label,
      kind: spec.kind,
      currentValue,
      suggestedValue: hasSuggestion ? suggestedText : null,
      hasSuggestion,
      changed,
    };
  });

  const changedFields = fields.filter(entry => entry.changed);
  return {
    sourceRevision: {
      draftId: source.draftId,
      revisionId: source.revisionId,
      revisionNumber: source.revisionNumber,
      contentHash: source.contentHash,
    },
    currentRevision: aiResult?.currentRevision || null,
    fields,
    changedFields,
    hasChanges: changedFields.length > 0,
    ambiguityFlags: Array.isArray(suggestions.ambiguityFlags) ? suggestions.ambiguityFlags : [],
    duplicateCandidates: Array.isArray(suggestions.duplicateCandidates) ? suggestions.duplicateCandidates : [],
    unresolved: Array.isArray(suggestions.unresolved) ? suggestions.unresolved : [],
    confidence: typeof suggestions.confidence === 'string' ? suggestions.confidence : 'low',
  };
}

export function checkAiSuggestionStaleness(aiResult, {savedDraft, savedRevision, currentForm} = {}) {
  const source = aiResult?.sourceRevision;
  if (
    !source ||
    !Number.isSafeInteger(source.draftId) ||
    !Number.isSafeInteger(source.revisionId) ||
    !Number.isSafeInteger(source.revisionNumber) ||
    typeof source.contentHash !== 'string'
  ) {
    return {
      stale: true,
      code: 'invalid_revision',
      reason: 'AI output is missing source revision metadata and cannot be applied.',
    };
  }

  const currentRev = aiResult?.currentRevision;
  if (
    currentRev &&
    (currentRev.draftId !== source.draftId || currentRev.revisionId !== source.revisionId)
  ) {
    return {
      stale: true,
      code: 'server_revision_changed',
      reason: `These suggestions targeted revision #${source.revisionNumber}, but the draft moved to revision #${currentRev.revisionNumber ?? 'newer'} on the server.`,
    };
  }

  const activeDraftId = savedDraft?.draftId ?? savedRevision?.draftId ?? savedRevision?.id ?? null;
  const activeRevisionId = savedDraft?.revisionId ?? savedRevision?.revisionId ?? savedRevision?.id ?? null;
  const activeContentHash = savedDraft?.contentHash ?? savedRevision?.contentHash ?? savedRevision?.content_hash ?? null;

  if (activeDraftId !== source.draftId) {
    return {
      stale: true,
      code: 'draft_changed',
      reason: 'A different draft is currently open. These AI suggestions cannot be applied here.',
    };
  }

  if (activeRevisionId !== source.revisionId) {
    return {
      stale: true,
      code: 'revision_changed',
      reason: `These suggestions were generated for revision #${source.revisionNumber}, but a newer revision is now saved. Request fresh AI suggestions before applying.`,
    };
  }

  if (activeContentHash && activeContentHash !== source.contentHash) {
    return {
      stale: true,
      code: 'content_hash_mismatch',
      reason: `Revision #${source.revisionNumber} content hash no longer matches the AI snapshot. Request fresh AI suggestions before applying.`,
    };
  }

  if (currentForm && savedRevision) {
    const savedComparable = extractRevisionComparableFields(savedRevision);
    const formComparable = extractRevisionComparableFields(currentForm);
    if (
      formComparable.question !== savedComparable.question ||
      formComparable.yesRule !== savedComparable.yesRule ||
      formComparable.noRule !== savedComparable.noRule ||
      !sameList(formComparable.sources, savedComparable.sources)
    ) {
      return {
        stale: true,
        code: 'unsaved_edits',
        reason: `You have unsaved edits since revision #${source.revisionNumber}. Save a new revision or revert your edits before applying AI suggestions.`,
      };
    }
  }

  if (currentForm && aiResult?.sourceForm) {
    const sf = aiResult.sourceForm;
    if (
      (sf.question !== undefined && normalizeText(currentForm.question) !== normalizeText(sf.question)) ||
      (sf.category !== undefined && currentForm.category !== undefined && currentForm.category !== sf.category) ||
      (sf.collateral !== undefined && currentForm.collateral !== undefined && currentForm.collateral !== sf.collateral)
    ) {
      return {
        stale: true,
        code: 'unsaved_edits',
        reason: `The form changed after revision #${source.revisionNumber} was analyzed. Save your edits and run AI assistance again.`,
      };
    }
  }

  return {stale: false, code: null, reason: ''};
}

export function applySelectedAiSuggestions({
  savedRevision,
  aiResult,
  selectedFields,
  savedDraft,
  currentForm,
}) {
  const staleness = checkAiSuggestionStaleness(aiResult, {savedDraft, savedRevision, currentForm});
  if (staleness.stale) {
    const err = new Error(staleness.reason);
    err.code = staleness.code;
    throw err;
  }

  const diff = buildAiSuggestionDiff(savedRevision, aiResult);
  const selectedSet = new Set(Array.isArray(selectedFields) ? selectedFields : [...(selectedFields || [])]);
  const validChangedMap = new Map(diff.changedFields.map(entry => [entry.field, entry]));

  const appliedFields = [];
  for (const field of selectedSet) {
    if (validChangedMap.has(field)) {
      appliedFields.push(field);
    }
  }

  if (appliedFields.length === 0) {
    const err = new Error('Select at least one changed AI suggestion field to accept.');
    err.code = 'no_fields_selected';
    throw err;
  }

  const baseComparable = extractRevisionComparableFields(savedRevision || {});
  const nextComparable = {
    question: baseComparable.question,
    yesRule: baseComparable.yesRule,
    noRule: baseComparable.noRule,
    sources: [...baseComparable.sources],
  };

  for (const field of appliedFields) {
    const entry = validChangedMap.get(field);
    nextComparable[field] = entry.kind === 'list'
      ? [...entry.suggestedValue]
      : entry.suggestedValue;
  }

  const payload = {
    question: nextComparable.question,
    category: readField(savedRevision, 'category') || 'General',
    tradingClose: readField(savedRevision, 'tradingClose', 'trading_close') ?? null,
    observationTime: readField(savedRevision, 'observationTime', 'observation_time') ?? null,
    resolutionDeadline: readField(savedRevision, 'resolutionDeadline', 'resolution_deadline') ?? null,
    yesRule: nextComparable.yesRule,
    noRule: nextComparable.noRule,
    equalityRule: normalizeText(readField(savedRevision, 'equalityRule', 'equality_rule')),
    sources: nextComparable.sources,
    fallbackRule: normalizeText(readField(savedRevision, 'fallbackRule', 'fallback_rule')),
    unavailableDataRule: normalizeText(readField(savedRevision, 'unavailableDataRule', 'unavailable_data_rule')),
    collateral: readField(savedRevision, 'collateral'),
    resolver: normalizeText(readField(savedRevision, 'resolver')),
    policyVersion: normalizeText(readField(savedRevision, 'policyVersion', 'policy_version')),
    implementationVersion: normalizeText(readField(savedRevision, 'implementationVersion', 'implementation_version')),
    metadata: parseMetadata(savedRevision),
    origin: 'ai_assisted',
  };

  return {
    draftId: diff.sourceRevision.draftId,
    expectedRevisionId: diff.sourceRevision.revisionId,
    appliedFields,
    payload,
  };
}
