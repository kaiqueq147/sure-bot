const {connectCdp}=await import('../src/desktop.js');
const c=await connectCdp(9222,false);
await c.command('Page.navigate',{url:'https://discord.com/channels/@me'});
await new Promise(r=>setTimeout(r,10000));
console.log('url', await c.evaluate('JSON.stringify(location.href)'));
console.log('aria', await c.evaluate(`JSON.stringify([...document.querySelectorAll('[aria-label]')].map(e=>e.getAttribute('aria-label')).filter(x=>x&&x.length<40).slice(0,40))`));
c.close();
