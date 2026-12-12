import { Betako, randomCpf } from "./client.mjs";

const cpf = randomCpf();
const b = new Betako({ account: cpf });
const r = await b.register({
  cpf,
  email: `t${Date.now()}@gmail.com`,
  password: "Abc12345",
  phone: "11" + (900000000 + Math.floor(Math.random() * 99999999)),
});
console.log("register", r.ok, r.fieldErrors);
console.log("balance", await b.balance());
if (r.ok) {
  console.log("profile", await b.completeProfile({ name: "Jogador Teste", birthDate: "1995-05-10", cpf }));
  const dep = await b.createDeposit(1000);
  console.log("deposit", dep);
  if (dep.id) console.log("pix", await b.depositPix(dep.id));
  console.log("boosts", (await b.boosts()).slice(0, 2));
  console.log("bet", await b.bet("51f2f285-d379-4f8e-933e-e02ccfe152b8", 3.16, 100));
  console.log("balance2", await b.balance());
}
