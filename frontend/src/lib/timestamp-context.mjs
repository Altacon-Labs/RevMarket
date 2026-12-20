// Pure helpers for displaying close, observation, and deadline timestamps with
// explicit local, UTC, and exact stored Unix-second context.

const MAX_UNIX_SECONDS = 8_640_000_000_000;

export function resolveTimeZone(timeZone) {
  const candidate = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    return {ok: false, error: 'Timezone must be a non-empty IANA timezone identifier.'};
  }
  try {
    new Intl.DateTimeFormat('en-US', {timeZone: candidate});
    return {ok: true, timeZone: candidate};
  } catch {
    return {ok: false, error: `Invalid timezone: ${candidate}`};
  }
}

export function parseStoredTimestamp(value) {
  if (value === null || value === undefined || value === '') {
    return {ok: false, empty: true, error: 'Timestamp is missing.'};
  }
  let seconds;
  if (typeof value === 'bigint') {
    if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      return {ok: false, empty: false, error: `Invalid stored timestamp: ${String(value)}`};
    }
    seconds = Number(value);
  } else if (typeof value === 'number') {
    seconds = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      return {ok: false, empty: false, error: `Invalid stored timestamp: ${value}`};
    }
    seconds = Number(trimmed);
  } else {
    return {ok: false, empty: false, error: `Invalid stored timestamp type: ${typeof value}`};
  }

  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > MAX_UNIX_SECONDS) {
    return {ok: false, empty: false, error: `Invalid stored timestamp: ${String(value)}`};
  }
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) {
    return {ok: false, empty: false, error: `Out-of-range timestamp: ${String(value)}`};
  }
  return {ok: true, seconds};
}

export function formatUtcTimestampIso(seconds) {
  const parsed = parseStoredTimestamp(seconds);
  if (!parsed.ok) return null;
  const iso = new Date(parsed.seconds * 1000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

export function formatLocalTimestamp(seconds, {timeZone, locale = 'en-US'} = {}) {
  const parsed = parseStoredTimestamp(seconds);
  if (!parsed.ok) return {ok: false, error: parsed.error};

  const tzResult = resolveTimeZone(timeZone);
  if (!tzResult.ok) return {ok: false, error: tzResult.error};

  const date = new Date(parsed.seconds * 1000);
  const formatter = new Intl.DateTimeFormat(locale, {
    timeZone: tzResult.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  });

  const parts = Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter(part => part.type !== 'literal')
      .map(part => [part.type, part.value]),
  );

  const zoneLabel = parts.timeZoneName ? ` ${parts.timeZoneName}` : '';
  const formatted = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}${zoneLabel} (${tzResult.timeZone})`;
  return {ok: true, formatted, timeZone: tzResult.timeZone, zoneName: parts.timeZoneName || tzResult.timeZone};
}

export function formatTimestampContext(value, {timeZone, locale = 'en-US', emptyLabel = 'Not set'} = {}) {
  if (value === null || value === undefined || value === '') {
    return {
      valid: false,
      empty: true,
      seconds: null,
      timeZone: null,
      local: emptyLabel,
      utc: emptyLabel,
      exact: emptyLabel,
      summary: emptyLabel,
      error: null,
    };
  }

  const parsed = parseStoredTimestamp(value);
  if (!parsed.ok) {
    return {
      valid: false,
      empty: false,
      seconds: null,
      timeZone: null,
      local: 'Invalid timestamp',
      utc: 'Invalid timestamp',
      exact: String(value),
      summary: `Invalid timestamp (${String(value)})`,
      error: parsed.error,
    };
  }

  const localResult = formatLocalTimestamp(parsed.seconds, {timeZone, locale});
  if (!localResult.ok) {
    return {
      valid: false,
      empty: false,
      seconds: parsed.seconds,
      timeZone: null,
      local: localResult.error,
      utc: formatUtcTimestampIso(parsed.seconds),
      exact: String(parsed.seconds),
      summary: `${localResult.error} · UTC: ${formatUtcTimestampIso(parsed.seconds)} · Stored: ${parsed.seconds}`,
      error: localResult.error,
    };
  }

  const utc = formatUtcTimestampIso(parsed.seconds);
  const exact = String(parsed.seconds);
  return {
    valid: true,
    empty: false,
    seconds: parsed.seconds,
    timeZone: localResult.timeZone,
    local: localResult.formatted,
    utc,
    exact,
    summary: `Local: ${localResult.formatted} · UTC: ${utc} · Stored: ${exact}`,
    error: null,
  };
}
