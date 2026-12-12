const {connectCdp}=await import('../src/desktop.js');
const c=await connectCdp(9222,false);
console.log(await c.evaluate(`(()=>{const t=[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent.trim()==='Início');if(!t)return 'no';t.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));t.click();return 'ok'})()`));
await new Promise(r=>setTimeout(r,5000));
console.log((await c.evaluate('JSON.stringify(document.body.innerText.slice(0,300))')));
console.log('missões?', await c.evaluate(`JSON.stringify(/Miss[õo]es/.test(document.body.innerText))`));
c.close();
