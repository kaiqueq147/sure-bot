const {connectCdp}=await import('../src/desktop.js');
const c=await connectCdp(9222,false);
await c.command('Page.navigate',{url:'https://discord.com/quests'});
await new Promise(r=>setTimeout(r,9000));
console.log('url', await c.evaluate('JSON.stringify(location.href)'));
console.log('text', (await c.evaluate('JSON.stringify(document.body.innerText.slice(0,400))')));
console.log('buttons', await c.evaluate(`JSON.stringify([...document.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(Boolean).slice(0,25))`));
c.close();
