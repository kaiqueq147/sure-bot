const {connectCdp}=await import('../src/desktop.js');
const c=await connectCdp(9222,false);
console.log('click', await c.evaluate(`(()=>{const b=[...document.querySelectorAll('[aria-label]')].find(e=>e.getAttribute('aria-label')==='Descubra');if(!b)return 'no';b.click();return 'ok'})()`));
await new Promise(r=>setTimeout(r,4000));
console.log('url', await c.evaluate('JSON.stringify(location.href)'));
console.log('text', (await c.evaluate('JSON.stringify(document.body.innerText.slice(0,300))')));
console.log('items', await c.evaluate(`JSON.stringify([...document.querySelectorAll('[aria-label],[role=tab],button')].map(e=>e.getAttribute('aria-label')||e.textContent.trim()).filter(x=>x&&x.length<30).slice(0,50))`));
c.close();
