import {formatTimestampContext} from '../lib/timestamp-context.mjs';

export default function TimestampContext({
  value,
  timeZone,
  emptyLabel = 'Not set',
  inline = false,
  prefix = '',
}) {
  const ctx = formatTimestampContext(value, {timeZone, emptyLabel});
  if (ctx.empty) {
    return <span>{prefix}{ctx.summary}</span>;
  }
  if (!ctx.valid) {
    return (
      <span className="form-error" role="alert" data-stored-timestamp={ctx.exact}>
        {prefix}{ctx.summary}
      </span>
    );
  }
  if (inline) {
    return (
      <span className="timestamp-context" data-stored-timestamp={ctx.exact}>
        {prefix}
        <span>Local: {ctx.local}</span>
        {' · '}
        <span>UTC: {ctx.utc}</span>
        {' · '}
        <span>Stored: <code>{ctx.exact}</code></span>
      </span>
    );
  }
  return (
    <span
      className="timestamp-context"
      data-stored-timestamp={ctx.exact}
      style={{display: 'grid', gap: '2px', fontSize: '12px', lineHeight: '17px'}}
    >
      <span>Local: <strong>{ctx.local}</strong></span>
      <span>UTC: <strong>{ctx.utc}</strong></span>
      <span>Stored: <code>{ctx.exact}</code></span>
    </span>
  );
}
