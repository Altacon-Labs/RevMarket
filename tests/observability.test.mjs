import test from 'node:test';
import assert from 'node:assert/strict';
import {writeStructuredLog,boundedReasonCode} from '../shared/observability.mjs';

test('structured log fields exclude wallet signatures, session cookies, prompts and resolver secrets',()=>{
  const lines=[];
  writeStructuredLog('info',{service:'revmarket-worker',event:'worker_attempt_started',correlationId:'attempt-1',reasonCode:'worker_attempt_started',marketId:4,attempt:2,walletSignature:'sig-secret',sessionCookie:'cookie-secret',prompt:'prompt-secret',resolverSecret:'resolver-secret'},line=>lines.push(line));
  assert.equal(lines.length,1);
  assert.match(lines[0],/"correlationId":"attempt-1"/);
  for(const secret of ['sig-secret','cookie-secret','prompt-secret','resolver-secret'])assert.equal(lines[0].includes(secret),false);
});

test('settlement review reason code is allowed and unknown codes fall back',()=>{
  assert.equal(boundedReasonCode('sources_need_review'),'sources_need_review');
  assert.equal(boundedReasonCode('sources_disagree'),'request_failed');
  const lines=[];
  const record=writeStructuredLog('info',{service:'revmarket-worker',event:'worker_settlement_review',reasonCode:'sources_need_review',marketId:4,evidenceDigest:'a'.repeat(64),errorCode:'PRICE_SPREAD_EXCEEDED',price:'12000000000',evidenceUrl:'https://example.org/proof'},line=>lines.push(line));
  assert.equal(record.reasonCode,'sources_need_review');assert.equal(record.errorCode,'PRICE_SPREAD_EXCEEDED');
  assert.equal(lines[0].includes('12000000000'),false);assert.equal(lines[0].includes('example.org'),false);
});
