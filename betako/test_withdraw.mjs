import { Betako, randomCpf } from "./client.mjs";

const cpf = randomCpf();
const b = new Betako({ account: cpf });
const reg = await b.register({ cpf, email: `t${Date.now()}@gmail.com`, password: "Abc12345", phone: "11" + (900000000 + Math.floor(Math.random() * 99999999)) });
console.log("reg", reg.ok);
await b.completeProfile({ name: "Jogador Teste", birthDate: "1995-05-10", cpf });
const dep = await b.createDeposit(1000);
console.log("dep", dep);
if (dep.id) {
  console.log("sim", await b.simulatePayment(dep.id));
  await new Promise((r) => setTimeout(r, 1500));
  console.log("balance", await b.balance());
  console.log("withdraw", JSON.stringify(await b.withdraw(1000, { type: "email", key: "destino@teste.com" })));
  console.log("balance2", await b.balance());
}
