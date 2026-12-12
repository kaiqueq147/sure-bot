/** Demo: `npx tsx scripts/cyberscore-live.ts [idOuSlug]` — lista ao vivo e escuta o socket. */
import { CyberscoreApi, CyberscoreLive, CYBERSCORE_ROOMS } from "../src/sources/cyberscore.js";

const api = new CyberscoreApi();
const live = await api.live();
for (const m of live) console.log(m.id, m.status, `${m.team_radiant?.name} ${m.score_team_radiant ?? 0}-${m.score_team_dire ?? 0} ${m.team_dire?.name}`, `bo=${m.best_of_score}`);

const target = process.argv[2] ?? live[0]?.id;
if (target) {
  const m = await api.match(target);
  console.log("\nmatch", m.id, m.slug, m.status, `game_time=${m.game_time}`, `kills ${m.score_team_radiant}-${m.score_team_dire}`);
}

const ws = new CyberscoreLive();
ws.join(CYBERSCORE_ROOMS.liveList, ...(target ? [CYBERSCORE_ROOMS.single(Number(String(target).split("-").pop()))] : []));
ws.on("connect", () => console.log("\n[socket conectado]"));
ws.on("disconnect", (r) => console.log("[socket caiu]", r));
ws.on("event", (name, data) => {
  const d = data as Record<string, unknown>;
  console.log(name, JSON.stringify(d).slice(0, 300));
});
ws.start();
setTimeout(() => { ws.stop(); process.exit(0); }, Number(process.env.SECS ?? 45) * 1000);
