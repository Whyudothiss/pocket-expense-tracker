import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createInventory } from "../src/feasibility.mjs";

const directory = fileURLToPath(new URL("../private/", import.meta.url));
const destination = new URL("../private/inventory.json", import.meta.url);
try {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(
    destination,
    `${JSON.stringify(createInventory(), null, 2)}\n`,
    { flag: "wx", mode: 0o600 },
  );
  console.log(
    `Created ${fileURLToPath(destination)}\nOptional CLI coverage inventory only; app setup is in Connections. Never add bank credentials.\nRun npm run coverage to see unverified and excluded routes. They do not block the MVP.`,
  );
} catch (error) {
  if (error.code === "EEXIST")
    console.log(
      "Your private inventory already exists; it was left unchanged.",
    );
  else {
    console.error(`Setup failed: ${error.message}`);
    process.exitCode = 1;
  }
}
