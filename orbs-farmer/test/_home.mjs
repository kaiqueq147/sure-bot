const {connectCdp}=await import('../src/desktop.js');
const c=await connectCdp(9222,false);
await c.evaluate(`(()=>{const b=[...document.querySelectorAll('[aria-label]')].find(e=>e.getAttribute('aria-label')==='Descubra');b&&b.click();return 1})()`);
await new Promise(r=>setTimeout(r,3000));
await c.evaluate(`(()=>{const b=[...document.querySelectorAll('[role=tab],button')].find(e=>e.textContent.trim()==='Início');b&&b.click();return 1})()`);
await new Promise(r=>setTimeout(r,4000));
console.log('quests?', await c.evaluate(`JSON.stringify({q:/Miss[õo]es/i.test(document.body.innerText), text:document.body.innerText.slice(0,200)})`));
console.log('tabs', await c.evaluate(`JSON.stringify([...document.querySelectorAll('[role=tab]')].map(e=>e.textContent.trim()).slice(0,15))`));
c.close();
