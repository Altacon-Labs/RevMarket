import test from 'node:test';
import assert from 'node:assert/strict';
import {resolvePrice,resolveEvent,evaluatePrice,evaluateEvent,digest} from '../service/policy.mjs';
import {parseAmount,formatAmount,priceUnits} from '../shared/amount.mjs';
const prices=()=>['10000000000','10100000000','10050000000'].map((price,i)=>({source:`source${i}`,price,observedAt:200}));
test('median preserves integer precision and rejects weak, stale and divergent evidence',()=>{
  assert.equal(resolvePrice(prices(),200,205),10050000000n);
  for(const x of [prices().slice(1),prices().map(x=>({...x,source:'same'})),prices().map(x=>({...x,observedAt:100})),prices().map((x,i)=>({...x,price:i===0?'20000000000':x.price})),prices().map(x=>({...x,price:'NaN'}))]) assert.throws(()=>resolvePrice(x,200,205));
  assert.throws(()=>resolvePrice(prices(),200,291)); assert.throws(()=>resolvePrice(prices(),200,199));
});
const event=()=>[0,1].map(i=>({source:`host${i}`,marketId:4,questionHash:digest('Question'),outcome:0,confidence:9000,observedAt:200,evidenceUrl:'https://example.org/proof'}));
const context={id:4,question:'Question',closesAt:200,now:205};
test('event requires matching market, evidence, timestamps and unanimous sources',()=>{
  assert.deepEqual(resolveEvent(event(),context),{outcome:0,confidence:9000});
  for(const change of [{outcome:1},{confidence:7999},{questionHash:'wrong'},{marketId:5},{observedAt:0},{observedAt:999},{evidenceUrl:'http://unsafe'},{source:'host0'}]){
    const rows=event(); rows[1]={...rows[1],...change}; assert.throws(()=>resolveEvent(rows,context));
  }
  assert.throws(()=>resolveEvent(event().slice(1),context));
});
test('amount codecs avoid floating point and reject ambiguous inputs',()=>{
  assert.equal(parseAmount('9007199254.7409931'),90071992547409931n);
  assert.equal(formatAmount(90071992547409931n),'9007199254.7409931');
  assert.equal(priceUnits('123.12345678'),12312345678n);
  for(const x of ['0','-1','1e3','NaN','1.12345678','01',' 1'])assert.throws(()=>parseAmount(x));
});

const priceRows=list=>list.map(([source,price])=>({source,price,observedAt:200}));
const eventRows=list=>list.map(([source,outcome])=>({source,marketId:4,questionHash:digest('Question'),outcome,confidence:9000,observedAt:200,evidenceUrl:`https://example.org/${source}`}));
const permutations=rows=>rows.length<=1?[rows]:rows.flatMap((row,i)=>permutations([...rows.slice(0,i),...rows.slice(i+1)]).map(rest=>[row,...rest]));

test('unanimous sources resolve with the existing decisions',()=>{
  assert.deepEqual(evaluatePrice(prices(),200,205),{status:'resolved',decision:10050000000n});
  assert.deepEqual(evaluateEvent(event(),context),{status:'resolved',decision:{outcome:0,confidence:9000}});
});

test('a spread of exactly 2% resolves and one more unit needs review',()=>{
  assert.deepEqual(evaluatePrice(priceRows([['a','9900'],['b','10000'],['c','10100']]),200,205),{status:'resolved',decision:10000n});
  assert.deepEqual(evaluatePrice(priceRows([['a','9900'],['b','10000'],['c','10101']]),200,205),{
    status:'review',reasonCode:'PRICE_SPREAD_EXCEEDED',sources:['a','b','c'],
    observations:[{source:'a',price:'9900',observedAt:200},{source:'b',price:'10000',observedAt:200},{source:'c',price:'10101',observedAt:200}],
    outliers:[],
  });
});

test('outliers name sources beyond 2% of the median and may be empty',()=>{
  const outlier=evaluatePrice(priceRows([['z','12000'],['m','10000'],['a','10010']]),200,205);
  assert.equal(outlier.reasonCode,'PRICE_SPREAD_EXCEEDED');
  assert.deepEqual(outlier.sources,['a','m','z']);
  assert.deepEqual(outlier.outliers,['z']);
  const split=evaluatePrice(priceRows([['a','9850'],['b','10000'],['c','10150']]),200,205);
  assert.equal(split.status,'review');assert.equal(split.reasonCode,'PRICE_SPREAD_EXCEEDED');
  assert.deepEqual(split.outliers,[]);
});

test('split events give the same review and digest in every order',()=>{
  for(const rows of [eventRows([['h1',0],['h0',1]]),eventRows([['h2',1],['h0',0],['h1',0]])]){
    const results=permutations(rows).map(order=>evaluateEvent(order,context));
    for(const result of results){
      assert.deepEqual(result,results[0]);
      assert.equal(digest(result),digest(results[0]));
    }
    assert.equal(results[0].status,'review');assert.equal(results[0].reasonCode,'OUTCOME_CONFLICT');
    assert.deepEqual(results[0].sources,rows.map(x=>x.source).sort());
    assert.deepEqual(results[0].observations.map(x=>x.source),results[0].sources);
  }
  const prices=permutations(priceRows([['b','10000'],['a','9000'],['c','10010']])).map(order=>evaluatePrice(order,200,205));
  for(const result of prices)assert.deepEqual(result,prices[0]);
});

test('missing and duplicate sources need review before validation',()=>{
  assert.deepEqual(evaluatePrice(prices().slice(1),200,205),{status:'review',reasonCode:'MISSING_SOURCES',sources:['source1','source2'],observations:[]});
  assert.deepEqual(evaluatePrice(priceRows([['b','1'],['a','bad'],['b','2']]),200,205),{status:'review',reasonCode:'DUPLICATE_SOURCES',sources:['a','b','b'],observations:[]});
  assert.deepEqual(evaluateEvent(event().slice(1),context),{status:'review',reasonCode:'MISSING_SOURCES',sources:['host1'],observations:[]});
  assert.deepEqual(evaluateEvent(eventRows([['h1',0],['h0',1],['h1',1]]),context),{status:'review',reasonCode:'DUPLICATE_SOURCES',sources:['h0','h1','h1'],observations:[]});
  assert.throws(()=>evaluatePrice([...prices(),{source:'extra',price:'10000000000',observedAt:200}],200,205),/Three independent sources required/);
});

test('invalid, stale or out-of-window data still throws',()=>{
  assert.throws(()=>evaluatePrice(prices(),200,291),/Price observation window missed/);
  assert.throws(()=>evaluatePrice(prices().slice(1),200,199),/Price observation window missed/);
  assert.throws(()=>evaluatePrice(prices().map(x=>({...x,observedAt:100})),200,205),/Invalid or stale price/);
  assert.throws(()=>evaluatePrice(prices().map((x,i)=>i===0?{...x,price:'NaN'}:{...x,price:i===1?'1':'99'}),200,205),/Invalid or stale price/);
  assert.throws(()=>evaluateEvent(event(),{...context,now:199}),/Market still open/);
  const stale=eventRows([['h0',0],['h1',1]]);stale[0].observedAt=0;
  assert.throws(()=>evaluateEvent(stale,context),/Invalid event evidence/);
  const wrong=eventRows([['h0',0],['h1',1]]);wrong[1].questionHash='wrong';
  assert.throws(()=>evaluateEvent(wrong,context),/Invalid event evidence/);
});

test('review observations keep only the selected fields',()=>{
  const price=evaluatePrice(priceRows([['a','9000'],['b','10000'],['c','10010']]).map(x=>({...x,raw:{body:'provider'}})),200,205);
  assert.deepEqual(Object.keys(price.observations[0]),['source','price','observedAt']);
  const rows=eventRows([['h0',0],['h1',1]]).map(x=>({...x,raw:'provider body'}));
  const result=evaluateEvent(rows,context);
  assert.deepEqual(Object.keys(result.observations[0]),['source','outcome','confidence','observedAt','evidenceUrl']);
  assert.equal(JSON.stringify([price,result]).includes('provider'),false);
});

test('resolvePrice and resolveEvent keep their error messages',()=>{
  assert.throws(()=>resolvePrice(prices().slice(1),200,205),{message:'Three independent sources required'});
  assert.throws(()=>resolvePrice(prices().map(x=>({...x,source:'same'})),200,205),{message:'Three independent sources required'});
  assert.throws(()=>resolvePrice(prices().map((x,i)=>({...x,price:i===0?'20000000000':x.price})),200,205),{message:'Price spread exceeds 2%'});
  assert.throws(()=>resolveEvent(event().slice(1),context),{message:'Distinct evidence sources required'});
  assert.throws(()=>resolveEvent(event().map(x=>({...x,source:'same'})),context),{message:'Distinct evidence sources required'});
  const split=event();split[1]={...split[1],outcome:1};
  assert.throws(()=>resolveEvent(split,context),{message:'Conflicting evidence; abstaining'});
});
