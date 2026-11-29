import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {sanitizeInput, buildPrompt, validateResponse} from '../backend/ai.mjs';
import {
  AI_ASSIST_TIMEOUT_MS,
  DEFAULT_API_TIMEOUT_MS,
  aiAssistSourceForm,
  describeAiAssistError,
  hasSameAiAssistForm,
  isAiAssistResultStale,
  planAiAssistRevision,
  requestAiAssist,
} from '../frontend/src/lib/backend.mjs';

// --- sanitizeInput tests ---
test('sanitizeInput extracts and truncates valid fields',()=>{
  const result=sanitizeInput({question:'Will BTC hit $100k?',category:'crypto',yesRule:'Price > $100k',noRule:'Price <= $100k',sources:['coinbase','kraken']});
  assert.equal(result.question,'Will BTC hit $100k?');
  assert.equal(result.category,'crypto');
  assert.equal(result.yesRule,'Price > $100k');
  assert.deepEqual(result.sources,['coinbase','kraken']);
});

test('sanitizeInput handles missing/invalid fields gracefully',()=>{
  const result=sanitizeInput({question:123,sources:'not-array'});
  assert.equal(result.question,'');
  assert.deepEqual(result.sources,[]);
});

test('sanitizeInput truncates long strings',()=>{
  const result=sanitizeInput({question:'x'.repeat(600)});
  assert.equal(result.question.length,512);
});

test('sanitizeInput caps sources at 10',()=>{
  const sources=Array.from({length:15},(_,i)=>`source${i}`);
  assert.equal(sanitizeInput({question:'Q',sources}).sources.length,10);
});

test('sanitizeInput rejects null/undefined/non-object',()=>{
  assert.throws(()=>sanitizeInput(null));
  assert.throws(()=>sanitizeInput(undefined));
  assert.throws(()=>sanitizeInput('string'));
});

// --- buildPrompt tests ---
test('buildPrompt includes question and rules',()=>{
  const prompt=buildPrompt({question:'Will it rain?',category:'weather',yesRule:'Rain observed',noRule:'No rain',sources:['weather.gov']});
  assert.ok(prompt.includes('Will it rain?'));
  assert.ok(prompt.includes('Rain observed'));
  assert.ok(prompt.includes('weather.gov'));
  assert.ok(prompt.includes('NEVER'));
  assert.ok(prompt.includes('valid JSON'));
});

test('buildPrompt handles empty sources',()=>{
  const prompt=buildPrompt({question:'Q',category:'',yesRule:'',noRule:'',sources:[]});
  assert.ok(prompt.includes('none specified'));
});

// --- validateResponse tests ---
test('validateResponse parses valid JSON response',()=>{
  const response=JSON.stringify({
    suggestedQuestion:'Will Bitcoin exceed $100,000 USD by December 31, 2026?',
    suggestedYesRule:'BTC/USD spot price > $100,000 on any major exchange',
    suggestedNoRule:'BTC/USD spot price <= $100,000',
    suggestedSources:['CoinGecko','CoinMarketCap','Kraken'],
    ambiguityFlags:['Specify exact time zone for the deadline'],
    duplicateCandidates:[],
    unresolved:['Which exchanges count as major?'],
    confidence:'high',
  });
  const result=validateResponse(response);
  assert.equal(result.suggestedQuestion,'Will Bitcoin exceed $100,000 USD by December 31, 2026?');
  assert.equal(result.confidence,'high');
  assert.equal(result.suggestedSources.length,3);
  assert.equal(result.ambiguityFlags.length,1);
  assert.equal(result.unresolved.length,1);
});

test('validateResponse handles markdown-fenced JSON',()=>{
  const response='Here is my analysis:\n```json\n{"suggestedQuestion":"Better question?","confidence":"medium"}\n```\nHope that helps!';
  const result=validateResponse(response);
  assert.equal(result.suggestedQuestion,'Better question?');
  assert.equal(result.confidence,'medium');
});

test('validateResponse rejects non-JSON',()=>{
  assert.throws(()=>validateResponse('This is just text'));
});

test('validateResponse rejects oversized responses',()=>{
  assert.throws(()=>validateResponse('x'.repeat(16385)));
});

test('validateResponse defaults missing fields safely',()=>{
  const result=validateResponse('{}');
  assert.equal(result.suggestedQuestion,null);
  assert.equal(result.suggestedYesRule,null);
  assert.deepEqual(result.suggestedSources,[]);
  assert.deepEqual(result.ambiguityFlags,[]);
  assert.equal(result.confidence,'low');
});

test('validateResponse truncates oversized arrays and strings',()=>{
  const response=JSON.stringify({
    suggestedSources:Array.from({length:20},(_,i)=>`source${i}`),
    ambiguityFlags:Array.from({length:20},(_,i)=>`flag${i}`),
    suggestedQuestion:'x'.repeat(600),
    confidence:'invalid',
  });
  const result=validateResponse(response);
  assert.equal(result.suggestedSources.length,10);
  assert.equal(result.ambiguityFlags.length,10);
  assert.equal(result.suggestedQuestion,null); // Exceeds 512 limit
  assert.equal(result.confidence,'low'); // Invalid falls back to low
});

test('validateResponse filters non-string array entries',()=>{
  const response=JSON.stringify({suggestedSources:['valid',123,null,{obj:true},'also valid']});
  const result=validateResponse(response);
  assert.deepEqual(result.suggestedSources,['valid','also valid']);
});

test('AI suggestion fixture is stale after form or draft revision changes',()=>{
  const result={
    sourceRevision:{draftId:4,revisionId:9},
    currentRevision:{draftId:4,revisionId:9},
    expectedDraftId:4,
    expectedRevisionId:9,
    sourceForm:{question:'Original question?',category:'event',collateral:'native'},
  };
  const currentDraft={draftId:4,revisionId:9};
  const currentForm={question:'Original question?',category:'event',collateral:'native'};
  assert.equal(isAiAssistResultStale(result,currentDraft,currentForm),false);
  assert.equal(isAiAssistResultStale(result,currentDraft,{...currentForm,question:'Edited question?'}),true);
  assert.equal(isAiAssistResultStale(result,{...currentDraft,draftId:5},currentForm),true);
  assert.equal(isAiAssistResultStale(result,{...currentDraft,revisionId:10},currentForm),true);
  assert.equal(isAiAssistResultStale({...result,currentRevision:{...result.currentRevision,revisionId:10}},currentDraft,currentForm),true);
});

// --- AI endpoint integration test ---
test('AI assist endpoint returns suggestions and records audit',async t=>{
  // We test via the API with a mock AI function
  const {openStore}=await import('../backend/store.mjs');
  const {createApi}=await import('../backend/app.mjs');
  const {Keypair}=await import('@stellar/stellar-sdk');
  const origin='http://127.0.0.1:5173';
  const db=openStore(':memory:');let clock=1000;
  const mockSuggestions={suggestedQuestion:'Refined question?',suggestedSources:['source1'],ambiguityFlags:['Be more specific'],duplicateCandidates:[],unresolved:[],confidence:'medium',model:'test-model',inputHash:'abc123'};
  const server=createApi({db,appOrigin:origin,now:()=>clock,getAiSuggestionsFn:async()=>mockSuggestions});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});db.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  async function call(path,opts={}){
    const h={Origin:origin,...opts.headers};if(opts.body!==undefined)h['Content-Type']='application/json';if(opts.cookie)h.Cookie=opts.cookie;
    const r=await fetch(base+'/api'+path,{method:opts.method||'GET',headers:h,body:opts.body===undefined?undefined:JSON.stringify(opts.body)});
    return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  }
  async function login(key){const c=await call('/auth/challenge',{method:'POST',body:{wallet:key.publicKey()}});return(await call('/auth/verify',{method:'POST',body:{id:c.body.id,signature:Buffer.from(key.signMessage(c.body.message)).toString('base64')}})).cookie;}
  const creator=Keypair.random();
  const cookie=await login(creator);
  const created=await call('/drafts',{method:'POST',cookie,body:{question:'Will BTC reach $100k?',tradingClose:2000}});
  assert.equal(created.status,201);
  const result=await call(`/drafts/${created.body.id}/ai-assist`,{method:'POST',cookie,body:{expectedRevisionId:created.body.revisionId}});
  assert.equal(result.status,200);
  assert.deepEqual(result.body.sourceRevision,{
    draftId:created.body.id,
    revisionId:created.body.revisionId,
    revisionNumber:1,
    contentHash:created.body.contentHash,
  });
  assert.deepEqual(result.body.currentRevision,result.body.sourceRevision);
  assert.equal(result.body.suggestions.suggestedQuestion,'Refined question?');
  assert.equal(result.body.suggestions.confidence,'medium');
  // Verify audit trail
  const audit=db.prepare('SELECT action FROM audit_events WHERE draft_id=? ORDER BY id DESC LIMIT 1').get(created.body.id);
  assert.equal(audit.action,'ai_assisted');
  // Verify origin updated
  const draft=db.prepare('SELECT origin FROM drafts WHERE id=?').get(created.body.id);
  assert.equal(draft.origin,'ai_assisted');
});

test('AI assist keeps its source revision when the draft changes during a delayed provider request',async t=>{
  const {openStore}=await import('../backend/store.mjs');
  const {createApi}=await import('../backend/app.mjs');
  const {Keypair}=await import('@stellar/stellar-sdk');
  const origin='http://127.0.0.1:5173';
  const db=openStore(':memory:');let clock=1000;
  let markProviderStarted,releaseProvider;
  const providerStarted=new Promise(resolve=>{markProviderStarted=resolve;});
  const providerResult=new Promise(resolve=>{releaseProvider=resolve;});
  let receivedInput;
  const server=createApi({
    db,
    appOrigin:origin,
    now:()=>clock,
    getAiSuggestionsFn:async input=>{
      receivedInput=input;
      markProviderStarted();
      await providerResult;
      return {suggestedQuestion:'Suggestion for the original draft?',confidence:'medium'};
    },
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});db.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  async function call(path,opts={}){
    const h={Origin:origin,...opts.headers};if(opts.body!==undefined)h['Content-Type']='application/json';if(opts.cookie)h.Cookie=opts.cookie;
    const r=await fetch(base+'/api'+path,{method:opts.method||'GET',headers:h,body:opts.body===undefined?undefined:JSON.stringify(opts.body)});
    return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  }
  async function login(key){const c=await call('/auth/challenge',{method:'POST',body:{wallet:key.publicKey()}});return(await call('/auth/verify',{method:'POST',body:{id:c.body.id,signature:Buffer.from(key.signMessage(c.body.message)).toString('base64')}})).cookie;}
  const creator=Keypair.random();
  const cookie=await login(creator);
  const created=await call('/drafts',{method:'POST',cookie,body:{question:'Original draft question?',tradingClose:2000}});
  const aiRequest=call(`/drafts/${created.body.id}/ai-assist`,{
    method:'POST',
    cookie,
    body:{expectedRevisionId:created.body.revisionId},
  });
  await providerStarted;
  const updated=await call(`/drafts/${created.body.id}`,{
    method:'PUT',
    cookie,
    body:{question:'Edited while AI was running?',tradingClose:2000,expectedRevisionId:created.body.revisionId},
  });
  assert.equal(updated.status,200);
  releaseProvider();
  const result=await aiRequest;
  assert.equal(result.status,200);
  assert.equal(receivedInput.question,'Original draft question?');
  assert.equal(result.body.suggestions.suggestedQuestion,'Suggestion for the original draft?');
  assert.equal(result.body.sourceRevision.revisionId,created.body.revisionId);
  assert.notEqual(result.body.sourceRevision.revisionId,updated.body.revisionId);
  assert.deepEqual(result.body.currentRevision,{
    draftId:created.body.id,
    revisionId:updated.body.revisionId,
    revisionNumber:updated.body.revisionNumber,
    contentHash:updated.body.contentHash,
  });
  const suggestionsForOldRevision={
    ...result.body,
    expectedDraftId:created.body.id,
    expectedRevisionId:created.body.revisionId,
    sourceForm:{question:'Original draft question?',category:'event',collateral:'native'},
  };
  assert.equal(isAiAssistResultStale(
    suggestionsForOldRevision,
    {draftId:created.body.id,revisionId:created.body.revisionId},
    {question:'Original draft question?',category:'event',collateral:'native'},
  ),true);
  assert.equal(db.prepare('SELECT question FROM draft_revisions WHERE id=?').get(updated.body.revisionId).question,'Edited while AI was running?');
});

test('AI assist rejects non-owner and non-editable drafts',async t=>{
  const {openStore}=await import('../backend/store.mjs');
  const {createApi}=await import('../backend/app.mjs');
  const {Keypair}=await import('@stellar/stellar-sdk');
  const origin='http://127.0.0.1:5173';
  const db=openStore(':memory:');let clock=1000;
  const admin=Keypair.random();
  const server=createApi({db,appOrigin:origin,now:()=>clock,superAdminWallets:[admin.publicKey()],getAiSuggestionsFn:async()=>({})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});db.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  async function call(path,opts={}){
    const h={Origin:origin,...opts.headers};if(opts.body!==undefined)h['Content-Type']='application/json';if(opts.cookie)h.Cookie=opts.cookie;
    const r=await fetch(base+'/api'+path,{method:opts.method||'GET',headers:h,body:opts.body===undefined?undefined:JSON.stringify(opts.body)});
    return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  }
  async function login(key){const c=await call('/auth/challenge',{method:'POST',body:{wallet:key.publicKey()}});return(await call('/auth/verify',{method:'POST',body:{id:c.body.id,signature:Buffer.from(key.signMessage(c.body.message)).toString('base64')}})).cookie;}
  const creator=Keypair.random(),other=Keypair.random(),reviewer=Keypair.random();
  const cc=await login(creator),co=await login(other),cr=await login(reviewer),ca=await login(admin);
  await call('/admin/reviewers',{method:'POST',cookie:ca,body:{wallet:reviewer.publicKey(),action:'add'}});
  const created=await call('/drafts',{method:'POST',cookie:cc,body:{question:'Q?',tradingClose:2000,resolutionDeadline:88400,yesRule:'Spot > 100',noRule:'Spot <= 100',sources:['https://api.coinbase.com/v2/prices/BTC-USD/spot'],unavailableDataRule:'Resolve Invalid if source unavailable'}});
  // Non-owner cannot request AI
  assert.equal((await call(`/drafts/${created.body.id}/ai-assist`,{method:'POST',cookie:co,body:{}})).status,403);
  // Submit to make it non-editable
  await call(`/drafts/${created.body.id}/submit`,{method:'POST',cookie:cc,body:{}});
  assert.equal((await call(`/drafts/${created.body.id}/ai-assist`,{method:'POST',cookie:cc,body:{}})).status,409);
});

function aiAssistResponse(revisionId = 42) {
  const revision={draftId:7,revisionId,revisionNumber:2,contentHash:'saved-hash'};
  return new Response(JSON.stringify({
    sourceRevision:revision,
    currentRevision:revision,
    suggestions:{suggestedQuestion:'A slow result still reaches the form?'},
  }),{status:200,headers:{'content-type':'application/json'}});
}

test('AI assist client keeps a longer explicit timeout than the generic browser API client',()=>{
  assert.equal(DEFAULT_API_TIMEOUT_MS,5000);
  assert.ok(AI_ASSIST_TIMEOUT_MS>=30_000);
  assert.ok(AI_ASSIST_TIMEOUT_MS>DEFAULT_API_TIMEOUT_MS);
});

test('AI assist client receives a provider result after five seconds inside the server budget',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let seen;
  const fetcher=async(url,init)=>{
    seen={url,init};
    await new Promise(resolve=>setTimeout(resolve,5100));
    return aiAssistResponse();
  };
  const pending=requestAiAssist(7,42,{fetcher});
  t.mock.timers.tick(5100);
  const result=await pending;
  assert.equal(seen.url,'/api/drafts/7/ai-assist');
  assert.equal(seen.init.method,'POST');
  assert.equal(seen.init.signal.aborted,false);
  assert.deepEqual(JSON.parse(seen.init.body),{expectedRevisionId:42});
  assert.equal(result.sourceRevision.revisionId,42);
  assert.equal(result.suggestions.suggestedQuestion,'A slow result still reaches the form?');
});

test('AI assist client times out on its own budget and reports a distinct timeout state',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const fetcher=async()=>{
    await new Promise(resolve=>setTimeout(resolve,AI_ASSIST_TIMEOUT_MS+1000));
    return aiAssistResponse();
  };
  const pending=requestAiAssist(7,42,{fetcher}).then(()=>null,error=>error);
  t.mock.timers.tick(AI_ASSIST_TIMEOUT_MS+1000);
  const error=await pending;
  assert.equal(error.code,'timeout');
  const feedback=describeAiAssistError(error);
  assert.equal(feedback.code,'timeout');
  assert.match(feedback.message,/\b35s\b/);
});

test('AI assist cancellation is not reported as a provider failure',async()=>{
  const controller=new AbortController();
  controller.abort();
  const fetcher=async(_url,init)=>{
    assert.equal(init.signal.aborted,true);
    throw new DOMException('Aborted','AbortError');
  };
  const error=await requestAiAssist(7,42,{signal:controller.signal,fetcher}).then(()=>null,error=>error);
  assert.equal(error.code,'aborted');
  assert.equal(describeAiAssistError(error),null);
});

test('disabled provider, rate limit and timeout produce distinct actionable feedback',()=>{
  const unavailable=describeAiAssistError(Object.assign(new Error('AI assistance is not configured'),{status:503,body:{error:'AI assistance is not configured'}}));
  const rateLimited=describeAiAssistError(Object.assign(new Error('Too many requests'),{status:429,body:{error:'Too many requests',retryAfterSeconds:12}}));
  const timedOut=describeAiAssistError(Object.assign(new Error('AI service timed out'),{status:502,body:{error:'AI service timed out'}}));
  assert.equal(unavailable.code,'unavailable');
  assert.match(unavailable.message,/disabled or unavailable/);
  assert.equal(rateLimited.code,'rate_limit');
  assert.match(rateLimited.message,/rate limited/);
  assert.match(rateLimited.message,/12 seconds/);
  assert.equal(timedOut.code,'timeout');
  assert.equal(new Set([unavailable.code,rateLimited.code,timedOut.code]).size,3);
  for(const feedback of [unavailable,rateLimited,timedOut]) assert.match(feedback.message,/saved draft|submit manually/);
});

test('an explicit AI retry reuses the saved revision when the form is unchanged',()=>{
  const sourceForm=aiAssistSourceForm({question:'  Will BTC reach 100k?  ',category:'event',collateral:'native'});
  assert.deepEqual(sourceForm,{question:'Will BTC reach 100k?',category:'event',collateral:'native'});
  const savedDraft={draftId:3,revisionId:9,revisionNumber:2,contentHash:'hash',form:sourceForm};
  assert.equal(hasSameAiAssistForm(savedDraft.form,sourceForm),true);
  assert.deepEqual(planAiAssistRevision({savedDraft,sourceForm}),{reuse:true,draftId:3,revisionId:9});
  assert.equal(planAiAssistRevision({savedDraft,sourceForm:{...sourceForm,question:'Edited?'}}).reuse,false);
  assert.equal(planAiAssistRevision({savedDraft,sourceForm:{...sourceForm,collateral:'other'}}).reuse,false);
  assert.deepEqual(planAiAssistRevision({savedDraft,sourceForm,overwriteRevisionId:11}),{reuse:false,draftId:3,expectedRevisionId:11});
  assert.deepEqual(planAiAssistRevision({savedDraft:null,sourceForm}),{reuse:false});
});

test('late AI suggestions from a reopened or switched draft cannot apply to the current form',()=>{
  const result={
    sourceRevision:{draftId:4,revisionId:9},
    currentRevision:{draftId:4,revisionId:9},
    expectedDraftId:4,
    expectedRevisionId:9,
    sourceForm:{question:'Original question?',category:'event',collateral:'native'},
  };
  const currentDraft={draftId:4,revisionId:9};
  const currentForm={question:'Original question?',category:'event',collateral:'native'};
  assert.equal(isAiAssistResultStale(result,currentDraft,currentForm),false);
  assert.equal(isAiAssistResultStale(result,null,currentForm),true);
  assert.equal(isAiAssistResultStale({...result,sourceRevision:{...result.sourceRevision,draftId:99}},currentDraft,currentForm),true);
  assert.equal(isAiAssistResultStale(result,{...currentDraft,revisionId:10},currentForm),true);
});

test('create modal keeps manual submission available while aborting late AI work',async()=>{
  const modalSource=await readFile(new URL('../frontend/src/components/CreateMarketModal.jsx',import.meta.url),'utf8');
  assert.match(modalSource,/AbortController/);
  assert.match(modalSource,/aiRequestRef\.current\.controller\.abort\(\)/);
  assert.match(modalSource,/request\.controller\.signal\.aborted/);
  assert.match(modalSource,/planAiAssistRevision\(/);
  assert.match(modalSource,/data-ai-state=\{aiState\}/);
  assert.match(modalSource,/state=\{aiError\?\.code \|\| \(aiLoading \? 'busy' : null\)\}/);
  assert.match(modalSource,/Retry AI assistance/);
  assert.match(modalSource,/disabled=\{busy \|\| previewMode \|\| !escrow\?\.label\}/);
});

test('AI assist returns 503 when not configured',async t=>{
  const {openStore}=await import('../backend/store.mjs');
  const {createApi}=await import('../backend/app.mjs');
  const {Keypair}=await import('@stellar/stellar-sdk');
  const origin='http://127.0.0.1:5173';
  const db=openStore(':memory:');let clock=1000;
  const server=createApi({db,appOrigin:origin,now:()=>clock});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});db.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  async function call(path,opts={}){
    const h={Origin:origin,...opts.headers};if(opts.body!==undefined)h['Content-Type']='application/json';if(opts.cookie)h.Cookie=opts.cookie;
    const r=await fetch(base+'/api'+path,{method:opts.method||'GET',headers:h,body:opts.body===undefined?undefined:JSON.stringify(opts.body)});
    return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  }
  async function login(key){const c=await call('/auth/challenge',{method:'POST',body:{wallet:key.publicKey()}});return(await call('/auth/verify',{method:'POST',body:{id:c.body.id,signature:Buffer.from(key.signMessage(c.body.message)).toString('base64')}})).cookie;}
  const creator=Keypair.random();
  const cookie=await login(creator);
  const created=await call('/drafts',{method:'POST',cookie,body:{question:'Q?',tradingClose:2000}});
  assert.equal((await call(`/drafts/${created.body.id}/ai-assist`,{method:'POST',cookie,body:{}})).status,503);
});
