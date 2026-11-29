import { randomBytes, createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const remote = process.argv.includes("--remote");
const args = process.argv.slice(2).filter((x) => x !== "--remote");
if (
  args.length !== 2 ||
  !["me", "partner"].includes(args[0]) ||
  args[1].length > 60 ||
  !args[1].trim()
) {
  console.error(
    'Usage: npm run provision -- me "Display name" [--remote]\n       npm run provision -- partner "Display name" [--remote]',
  );
  process.exit(1);
}
const [id, label] = args;
const token = randomBytes(32).toString("hex");
const hash = createHash("sha256").update(token).digest("hex");
const sqlString = (s) => `'${s.replaceAll("'", "''")}'`;
await mkdir(new URL("../private/", import.meta.url), {
  recursive: true,
  mode: 0o700,
});
const file = new URL(`../private/provision-${id}.sql`, import.meta.url);
const sql = `INSERT INTO users(id,label) VALUES(${sqlString(id)},${sqlString(label)}) ON CONFLICT(id) DO UPDATE SET label=excluded.label;\nDELETE FROM invites WHERE owner_id=${sqlString(id)} AND used_at IS NULL;\nINSERT INTO invites(hash,owner_id,expires_at) VALUES(${sqlString(hash)},${sqlString(id)},${Date.now() + 24 * 3600000});\n`;
await writeFile(file, sql, { mode: 0o600 });
const command = spawnSync(
  "npx",
  [
    "--no-install",
    "wrangler",
    "d1",
    "execute",
    "DB",
    remote ? "--remote" : "--local",
    "--file",
    fileURLToPath(file),
  ],
  { stdio: "inherit" },
);
if (command.status !== 0) process.exit(command.status ?? 1);
const output = new URL(
  `../private/invite-${id}${remote ? "-remote" : "-local"}.txt`,
  import.meta.url,
);
await writeFile(
  output,
  `One-time invitation for ${label}, valid for 24 hours.\nOpen the app at its final origin, choose Create passkey, and paste:\n${token}\n\nLost access? Provisioning another invitation adds a new passkey without deleting existing keys.\n`,
  { mode: 0o600 },
);
console.log(
  `Invitation saved to ${fileURLToPath(output)}. Keep it private; never commit it.`,
);
