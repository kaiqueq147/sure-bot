const {connectCdp}=await import('../src/desktop.js');
const c=await connectCdp(9222,false);
console.log(await c.evaluate(`(()=>{history.pushState({},'', '/quests'); window.dispatchEvent(new PopStateEvent('popstate')); return 'pushed'})()`));
await new Promise(r=>setTimeout(r,4000));
console.log('url', await c.evaluate('JSON.stringify(location.href)'));
console.log('text', (await c.evaluate('JSON.stringify(document.body.innerText.slice(0,500))')));
console.log('buttons', await c.evaluate(`JSON.stringify([...document.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(Boolean).slice(0,20))`));
c.close();
