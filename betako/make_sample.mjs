import * as XLSX from "xlsx";
import { randomCpf } from "./client.mjs";

const cpfs = Array.from({ length: 3 }, () => randomCpf());
const ws = XLSX.utils.aoa_to_sheet([["cpf"], ...cpfs.map((c) => [c])]);
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, "cpfs");
XLSX.writeFile(wb, "betako/exemplo_cpfs.xlsx");
console.log(cpfs.join("\n"));
