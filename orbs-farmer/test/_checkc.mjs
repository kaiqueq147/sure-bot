import fs from 'node:fs';
import { DiscordApi, fetchBuildNumber } from '../src/discord.js';
import { solveCaptchaInClient } from '../src/captcha.js';
const token=fs.readFileSync('.token','utf8').trim();
const api=new DiscordApi({token,buildNumber:await fetchBuildNumber(),releaseChannel:'stable'});
const {quests}=await api.listQuests({invalidate:true});
const q=quests.find(x=>x.userStatus?.completed_at && !x.userStatus?.claimed_at);
const platform=q.config.rewardsConfig?.platforms?.[0]??4;
const probe=await api.claim(q.id,platform);
const ctx={config:{cdpPort:9222,relaunchDiscord:false},signal:new AbortController().signal,log:{info(){},ok(){},warn:console.log,error:console.log,debug(){}}};
const cap=await solveCaptchaInClient(ctx,{sitekey:probe.data.captcha_sitekey,rqdata:probe.data.captcha_rqdata});
console.log('cap?',!!cap);
if(!cap) process.exit(0);
const sk=probe.data.captcha_sitekey;
for (const body of [{sitekey:sk,host:'discord.com',rqdata:probe.data.captcha_rqdata},{sitekey:sk}]) {
 const r=await fetch(`https://api.hcaptcha.com/checkcaptcha/${sk}/${cap}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 console.log('check',r.status,(await r.text()).slice(0,120));
}
