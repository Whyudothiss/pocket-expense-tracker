import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { assess, createInventory, formatReport } from "../src/feasibility.mjs";

const args = process.argv.slice(2);
const usage = "Usage: npm run coverage -- [--inventory PATH] [--json]";
let inventoryPath;
let json = false;
try {
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--json") json = true;
    else if (
      args[index] === "--inventory" &&
      args[index + 1] &&
      !args[index + 1].startsWith("--")
    )
      inventoryPath = resolve(args[++index]);
    else throw new Error(usage);
  }
  const registry = JSON.parse(
    await readFile(new URL("../data/sources.json", import.meta.url), "utf8"),
  );
  let inventory;
  let example = false;
  try {
    inventory = JSON.parse(
      await readFile(
        inventoryPath ?? new URL("../private/inventory.json", import.meta.url),
        "utf8",
      ),
    );
  } catch (error) {
    if (error.code !== "ENOENT" || inventoryPath) throw error;
    inventory = createInventory();
    inventory.example = true;
    example = true;
  }
  const result = assess(inventory, registry);
  const report = {
    ...result,
    checkedAt: registry.checkedAt,
    example,
    sources: registry.sources,
  };
  console.log(
    json
      ? JSON.stringify(report, null, 2)
      : `${example ? "No private inventory found; showing an UNCONFIRMED TEMPLATE. Run npm run setup.\n\n" : ""}${formatReport(result, registry)}`,
  );
  process.exitCode = result.status === "invalid" ? 1 : 0;
} catch (error) {
  console.error(`Coverage check failed: ${error.message}`);
  process.exitCode = 1;
}
