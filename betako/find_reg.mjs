for (let i = 0; i < 6; i++) {
  const a = await (await fetch("http://127.0.0.1:8792/api/accounts?status=pending&limit=1")).json();
  const cpf = a.items[0]?.cpf;
  if (!cpf) break;
  await fetch(`http://127.0.0.1:8792/api/account/${cpf}/register`, { method: "POST" });
  await new Promise((r) => setTimeout(r, 12000));
  const s = await (await fetch(`http://127.0.0.1:8792/api/accounts?q=${cpf}`)).json();
  console.log(cpf, s.items[0]?.status);
  if (s.items[0]?.status === "registered") { console.log("REGISTERED", cpf); break; }
}
