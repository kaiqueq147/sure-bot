const {connectCdp}=await import('../src/desktop.js');
const c=await connectCdp(9222,false);
console.log('click', await c.evaluate(`(()=>{const b=[...document.querySelectorAll('[aria-label]')].find(e=>e.getAttribute('aria-label')==='Caixa de Entrada');if(!b)return 'no';b.click();return 'ok'})()`));
await new Promise(r=>setTimeout(r,4000));
console.log('url', await c.evaluate('JSON.stringify(location.href)'));
console.log('tabs', await c.evaluate(`JSON.stringify([...document.querySelectorAll('[role=tab],[aria-selected],button')].map(e=>e.getAttribute('aria-label')||e.textContent.trim()).filter(x=>x&&x.length<40).slice(0,40))`));
console.log('text', (await c.evaluate('JSON.stringify(document.body.innerText.slice(0,400))')));
c.close();
