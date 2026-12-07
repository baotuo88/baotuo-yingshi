'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const matcher = require('../public/episode-match');
const inline = file => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8').match(/<script>\s*([\s\S]*?)<\/script>/)[1];
function app(t, detail) {
    let options; const sends = [], hrefs = [];
    const window = {location:{origin:'https://local', pathname:'/',search:''},BaotuoEpisodeMatch:matcher,
        history:{replaceState:(_,__,url)=>hrefs.push(url)},BaotuoVideoStorage:{setItem(){}}};
    vm.runInNewContext(inline('index.html'), {Vue:{reactive:x=>x,createApp:o=>{options=o;return {mount(){}};}},window,
        navigator:{language:'zh-CN'},fetch:detail,URLSearchParams,setTimeout,clearTimeout,AbortController});
    const a={site_key:'a',vod_id:'42',vod_name:'测试剧',vod_year:'2020'}, b={...a, site_key:'b'},
        frames=Array.from({length:2},()=>({contentWindow:{postMessage(){}},src:''}));
    const h=Object.assign(options.data(),options.methods,{$refs:{playerFrame:frames[0],alternateFrame:frames[1]},
        queueLibraryChange:(kind,key,value)=>sends.push({kind,key,value}),showDetail:true,currentGroup:{name:'测试剧',sources:[a,b]},
        currentSource:a,currentEpisode:{name:'第3集',rawName:'第3集',url:'http://old'},currentEpisodeIndex:2,
        currentDuration:1400,currentProgress:760,activePlayerId:'initial'});
    t.after(()=>{h.resetFallback();clearTimeout(h.noticeTimer);});
    function msg(slot,pid,type,data={},origin=window.location.origin) { h.onPlayerMessage({source:frames[slot].contentWindow,origin,
        data:{source:'baotuo-video-player',type,pid,...data}}); }
    return {h,frames,msg,sends,hrefs};
}
const rows = (str='第2集$https://b/2#第3集$https://b/3') => ({ok:true,json:async()=>({list:[{vod_name:'测试剧',vod_year:'2020',vod_play_url:str}]})});
test('manual candidates do not change history; errors and stale messages cannot migrate playback',async t=>{
    const {h,msg,frames,sends,hrefs} = app(t, async()=>rows());
    h.recordHistory(760,1400); await h.listFallbacks();
    const aKey=h.libraryKey(h.currentSource), row=h.fallbackRows[0]; assert.equal(row.index,1);
    assert.equal(h.currentSource.site_key,'a'); assert.equal(sends.length,1);
    h.chooseFallback(row); const first=h.fallbackTrial.id;
    assert.match(frames[1].src,/trial=1/); assert.match(frames[1].src,/t=760/);
    const sample={currentTime:760.5,duration:1430};
    msg(1,first,'ready',sample); msg(1,first,'progress',sample); msg(1,first,'error',{message:'试播失败'});
    assert.equal(h.currentSource.site_key,'a'); assert.equal(h.watchHistory[0].progress,760); assert.equal(h.watchHistory.length,1);
    assert.equal(hrefs.length,0); assert.equal(frames[1].src,'about:blank');
    h.chooseFallback(row); const second=h.fallbackTrial.id;
    msg(1,first,'fallback-started',sample); msg(0,second,'fallback-started',sample); msg(1,second,'fallback-started',sample,'https://wrong');
    assert.equal(h.currentSource.site_key,'a'); assert.ok(!sends.some(c=>!c.value));
    msg(1,second,'fallback-started',sample);
    assert.equal(h.currentSource.site_key,'b'); assert.equal(h.currentEpisodeIndex,1); assert.equal(h.activeFrame,1);
    assert.deepEqual(Array.from(h.watchHistory,r=>[r.site_key,r.episodeIndex,r.progress]),[['b',1,760.5]]);
    assert.equal(sends.at(-1).key,aKey); assert.equal(sends.at(-1).value,null); assert.match(hrefs[0],/site=b/);
    msg(0,'initial','ended', {duration:1400}); assert.equal(h.watchHistory[0].progress,760.5);
});
test('unlabeled episodes never match by display index; late scans are ignored after close',async t=>{
    let next=Promise.resolve(rows('$https://b/0#$https://b/1#$https://b/2'));
    const {h}=app(t,async()=>next); await h.listFallbacks();
    assert.equal(h.fallbackRows[0].index,-1); assert.match(h.fallbackNote,/没有明确/);
    let resolve; next=new Promise(r=>{resolve=r;}); const pending=h.listFallbacks(); h.closeDetail(false); resolve(rows()); await pending;
    assert.equal(h.fallbackRows.length,0); assert.equal(h.showDetail,false);
});
function iframe(target,duration,seekable=true) {
    const sent=[],listeners={},events={};
    const video={currentTime:0,duration,paused:true,seeking:false,seekable:{length:seekable?1:0,start:()=>0,end:()=>duration},addEventListener:(key,fn)=>listeners[key]=fn};
    const parent={postMessage:m=>sent.push(m)};
    const window={parent, location:{origin:'https://local',search:'?url=https://media&pid=7&trial=1&t='+target},addEventListener(){},
        yzmplayer:class {constructor(){this.video=video;} on(key,fn){events[key]=fn;} play(){} }};
    vm.runInNewContext(inline('player.html'),{window,URLSearchParams,document:{getElementById:()=>({classList:{add(){}}}),querySelector:()=>null}});
    return {sent,video,emit:name=>{listeners[name]?.();events[name]?.();}};
}
test('player confirms only after seek and advancing playback; short/non-seekable streams cannot confirm',()=>{
    const f=iframe(760,1400), confirmed=()=>f.sent.filter(m=>m.type==='fallback-started');
    f.emit('loadedmetadata'); f.emit('seeking'); f.emit('seeked'); f.emit('timeupdate'); assert.equal(confirmed().length,0);
    f.video.paused=false; f.emit('playing'); f.emit('timeupdate'); assert.equal(confirmed().length,0);
    f.video.currentTime=760.4; f.emit('timeupdate'); assert.equal(confirmed().length,1); assert.equal(confirmed()[0].pid,'7');
    const live=iframe(760,Infinity,false); live.video.paused=false; live.emit('playing'); live.video.currentTime=760.4; live.emit('timeupdate');
    assert.ok(!live.sent.some(m=>m.type==='fallback-started'));
    const short=iframe(760,200); assert.match(short.sent.find(m=>m.type==='error').message,/时长不足/);
});
