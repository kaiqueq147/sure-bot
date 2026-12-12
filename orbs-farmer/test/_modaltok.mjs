import fs from 'node:fs';
const {connectCdp, clickCheckbox}=await import('../src/desktop.js');
const {DiscordApi,fetchBuildNumber}=await import('../src/discord.js');
const token=fs.readFileSync('.token','utf8').trim();
const api=new DiscordApi({token,buildNumber:await fetchBuildNumber(),releaseChannel:'stable'});
const {quests}=await api.listQuests({invalidate:true});
const q=quests.find(x=>x.userStatus?.completed_at && !x.userStatus?.claimed_at);
const platform=q.config.rewardsConfig?.platforms?.[0]??4;
const c=await connectCdp(9222,false);
const fire=`(async()=>{const w=webpackChunkdiscord_app.push([[Symbol()],{},r=>r]);webpackChunkdiscord_app.pop();const has=(o,n)=>o&&n.every(k=>typeof o[k]==='function');for(const m of Object.values(w.c)){let e;try{e=m&&m.exports}catch(_){continue}if(!e)continue;for(const v of [e,...Object.values(e)]){if(!has(v,['get','post','Request']))continue;try{const r=await v.get({url:'/users/@me'});if(r&&r.status===200&&r.body&&r.body.id){window.__A=v;v.post({url:'/quests/${q.id}/claim-reward',body:{location:11,platform:${platform}}}).catch(()=>{});return 'fired'}}catch(_){}}}return 'no'})()`;
console.log('fire', await c.evaluate(fire, 20000));
for (let i=0;i<3;i++){ await new Promise(r=>setTimeout(r,2500)); console.log('click', await clickCheckbox(9222)); }
await new Promise(r=>setTimeout(r,5000));
const tok = await c.evaluate(`JSON.stringify(document.querySelector('textarea[name="h-captcha-response"],input[name="h-captcha-response"]')?.value||'')`);
console.log('hidden token len', tok.replace(/"/g,'').length, tok.slice(0,40));
if(tok && tok!=='""'){ const t=JSON.parse(tok); try{console.log('pd',JSON.parse(Buffer.from(t.split('.')[1],'base64url').toString()).pd)}catch{} }
const after=(await api.listQuests({invalidate:true})).quests.find(x=>x.id===q.id);
console.log('claimed:',after?.userStatus?.claimed_at);
c.close();
