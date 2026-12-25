import {randomUUID} from 'node:crypto';

const reasonCodes=new Set([
  'request_completed',
  'request_failed',
  'rate_limited',
  'database_unavailable',
  'invalid_request',
  'worker_scan_failed',
  'worker_attempt_failed',
  'worker_attempt_started',
  'worker_attempt_completed',
  'worker_attempt_retry',
  'evidence_persisted',
  'evidence_recovered',
  'evidence_missing',
  'evidence_mismatch',
  'evidence_recovery_failed',
  'sources_need_review',
]);
export function boundedReasonCode(value,fallback='request_failed'){return reasonCodes.has(value)?value:fallback;}
export function correlationId(value){return typeof value==='string'&&/^[a-zA-Z0-9._-]{1,80}$/.test(value)?value:randomUUID();}
export function writeStructuredLog(level,fields,write=console.log){
  const record={timestamp:new Date().toISOString(),level:level==='error'?'error':'info',service:fields.service==='revmarket-worker'?'revmarket-worker':'revmarket-api',event:/^[a-z_]{1,48}$/.test(fields.event||'')?fields.event:'operation',correlationId:correlationId(fields.correlationId),reasonCode:boundedReasonCode(fields.reasonCode)};
  if(Number.isInteger(fields.status)&&fields.status>=100&&fields.status<=599)record.status=fields.status;
  if(Number.isInteger(fields.durationMs)&&fields.durationMs>=0)record.durationMs=fields.durationMs;
  if(Number.isSafeInteger(fields.marketId)&&fields.marketId>=0)record.marketId=fields.marketId;
  if(Number.isInteger(fields.attempt)&&fields.attempt>0)record.attempt=fields.attempt;
  if(Number.isSafeInteger(fields.nextAttemptAt)&&fields.nextAttemptAt>=0)record.nextAttemptAt=fields.nextAttemptAt;
  if(typeof fields.evidenceDigest==='string'&&/^[0-9a-f]{64}$/.test(fields.evidenceDigest))record.evidenceDigest=fields.evidenceDigest;
  if(typeof fields.errorCode==='string'&&/^[A-Z0-9_]{1,48}$/.test(fields.errorCode))record.errorCode=fields.errorCode;
  if(['GET','POST','PUT','DELETE','HEAD','PATCH'].includes(fields.method))record.method=fields.method;
  if(typeof fields.route==='string'&&/^\/[a-zA-Z0-9_/:{}.-]{1,120}$/.test(fields.route))record.route=fields.route;
  write(JSON.stringify(record));return record;
}
