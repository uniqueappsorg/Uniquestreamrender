const test=require('node:test');
const assert=require('node:assert/strict');
const {report,clean}=require('./funding');
const record={type:'settings',amount:0,category:'General',name:'UPI',published:true,note:'test@example',date:'2026-12-05',updated:1};
test('Only published active payment addresses produce a QR',()=>{
  for(const flag of [{published:false},{archived:true}]){
    const result=report([{...record,...flag}]);
    assert.equal(result.upi,'');
    assert.equal(result.qr,undefined);
  }
  const result=report([record]);
  assert.equal(new URL(result.uri).searchParams.get('pa'),record.note);
  assert.match(result.qr,/^data:image\/gif;base64,/);
});
test('Reject invalid payment settings and ignore supplied image fields',()=>{
  for(const note of ['','a@','a@b&am=50','https://example.org/','x'.repeat(130)+'@example'])assert.equal(clean({...record,note}),undefined);
  assert.equal(clean({...record,qr:'untrusted'}).qr,undefined);
});
