import { database, migrate } from "../server/db.mjs";
await migrate(await database());
console.log("Order schema ready");
process.exit(0);
