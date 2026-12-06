'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {controller, STORAGE_KEY} = require('../public/library-sync');
const row = (key, n) => ({key, updatedAt:n, progress:n});
const state = (revision, ...history) => ({revision, history, favorites:[]});
function store() { const m = new Map(); return {getItem:k=>m.get(k), setItem:(k,v)=>m.set(k,v)}; }
function harness(t, api, storage=store(), mine=state(0)) {
    let library=mine, info;
    const c=controller({storage, api, local:()=>library, apply:v=>{library=v;}, status:v=>{info=v;}});
    t.after(c.stop); c.start();
    return {c, storage, library:()=>library, info:()=>info};
}
function deferred() { let resolve; const promise=new Promise(r=>{resolve=r;}); return {promise,resolve}; }

test('unpaired sessions stay local; pairing requires consent and imports only missing entries', async t=>{
    const cloud=row('x',1), mine=row('x',90), extra=row('z',4), calls=[];
    const {c,library}=harness(t,async(path,token,body)=>{ calls.push(path);
        if(path==='join') return {token:'T',state:state(2,cloud)};
        assert.equal(path,'changes'); assert.deepEqual(body.changes.map(c=>c.key),['z']); return {state:state(3,extra,cloud)};
    },store(),state(0,mine,extra));
    await c.refresh(); c.changed('history','x',mine); await assert.rejects(c.pair('join','12345678',false));
    assert.deepEqual(calls,[]); await c.pair('join','12345678',true); await c.refresh();
    assert.deepEqual(library().history,[extra,cloud]);
});
test('offline reload keeps a deletion and updates made before config succeeds; they are sent only after enable',async t=>{
    const st=store(), calls=[]; const x=row('x',4), y=row('y',7);
    const a=harness(t, async()=>({token:'T',state:state(7,x)}),st); await a.c.pair('create','',true);
    a.c.setEnabled(false); a.c.changed('history','x',null); a.c.stop();
    const b=harness(t,async(path,token,body)=>{calls.push(body); return {state:state(9,y)};},st);
    b.c.setEnabled(false); b.c.changed('history','y',y); await b.c.refresh(); assert.deepEqual(calls,[]);
    assert.deepEqual(b.library().history,[]);
    b.c.setEnabled(true); await new Promise(r=>setImmediate(r));
    assert.deepEqual(calls[0].changes.map(c=>[c.key,c.baseRevision]),[['x',7],['y',7]]);
    assert.deepEqual(b.library().history,[y]);
});
test('edits during POST survive earlier acknowledgement and rebase only a confirmed write',async t=>{
    for(const accept of [true,false]) {
        const calls=[], first=deferred(); const x=row('x',7), newer=row('x',9), other=row('x',8);
        const a=harness(t,async(path,token,body)=>{if(path==='create') return {token:'T',state:state(2)};
            calls.push(body); if(calls.length===1) return first.promise; return {state:state(4,accept?newer:other)};
        });
        await a.c.pair('create','',true); a.c.changed('history','x',x); const outstanding=a.c.refresh();
        a.c.changed('history','x',newer); first.resolve({state:state(3,accept?x:other)}); await outstanding;
        assert.equal(calls[1].changes[0].baseRevision,accept?3:2); assert.deepEqual(a.library().history,[accept?newer:other]); a.c.stop();
    }
});
test('offline unlink is revocation-only across restart and ignores late POST responses',async t=>{
    const st=store(), first=deferred(), local=row('x',3), paths=[];
    const a=harness(t,async path=>{paths.push(path); if(path==='create')return {token:'T',state:state(2,local)};
        if(path==='changes')return first.promise; throw Error('offline');},st);
    await a.c.pair('create','',true); a.c.changed('history','x',row('x',5)); const outstanding=a.c.refresh();
    await a.c.unlink(); a.c.changed('favorites','gone',row('gone',7)); first.resolve({state:state(9,row('remote',6))}); await outstanding;
    assert.deepEqual(a.library().history,[local]); assert.ok(a.info().unlinking); a.c.stop();
    const b=harness(t,async path=>{paths.push(path);return {ok:true};},st,state(0,local));
    await b.c.refresh(); b.c.changed('history','x',null); await b.c.refresh();
    assert.deepEqual(paths,['create','changes','unlink','unlink']); assert.deepEqual(b.library().history,[local]); assert.ok(!b.info().linked);
});
test('one invalid entry is kept locally and does not block the rest',async t=>{
    const bad=row('bad',3), good=row('good',4);
    const a=harness(t,async(path,token,body)=>{ if(path==='create') return {token:'T',state:state(0)};
        if(body.changes.some(c=>c.key==='bad')) throw Object.assign(Error('too large'),{status:413}); return {state:state(1,good)};
    },store(),state(0,bad,good));
    await a.c.pair('create','',true); await a.c.refresh(); assert.deepEqual(a.library().history,[good,bad]); assert.equal(a.info().pending,0);
    assert.match(a.info().message,/仅保存在本机/);
});
test('resuming prefers the saved site and film ID, including a source omitted from the snapshot',()=>{
    const fs = require('node:fs'), vm = require('node:vm');
    const html = fs.readFileSync(require('node:path').join(__dirname,'../public/index.html'),'utf8');
    const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(s=>s.includes('createApp({'));
    let methods;
    vm.runInNewContext(script,{Vue:{createApp:app=>{methods=app.methods;return {mount(){}};}}});
    for (const stored of [[{site_key:'a',vod_id:1}, {site_key:'a',vod_id:22}], [{site_key:'a',vod_id:1}]]) {
        let selected;
        methods.resumeWatch.call({openDetail(group,route,resume){selected=group.sources.find(s=>s.site_key===resume.site_key && String(s.vod_id)===String(resume.vod_id)); assert.equal(resume.progress,760);assert.equal(resume.episodeIndex,2);}},
            {key:'a:22',name:'Test',site_key:'a',vod_id:'22',sources:stored,progress:760,episodeIndex:2});
        assert.equal(String(selected.vod_id),'22');
    }
});
test('corrupt sync storage is treated as unpaired',async t=>{
    const st=store(); st.setItem(STORAGE_KEY,'{'); const a=harness(t,()=>assert.fail(),st,state(0,row('keep',1)));
    await a.c.refresh(); assert.equal(a.info().linked,false); assert.deepEqual(a.library().history,[row('keep',1)]);
});
