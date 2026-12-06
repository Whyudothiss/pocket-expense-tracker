import { readFile } from "node:fs/promises";
import { parseEmail, validTimestamp } from "../shared/parser";
const path = process.argv[2];
try {
  if (!path)
    throw new Error(
      "Usage: npm run parse:email -- private/redacted-email.json",
    );
  const sample = JSON.parse(await readFile(path, "utf8"));
  if (
    !["dbs", "posb", "ocbc"].includes(sample.provider) ||
    typeof sample.subject !== "string" ||
    typeof sample.body !== "string" ||
    !validTimestamp(sample.receivedAt)
  )
    throw new Error(
      "Use provider, subject, body and a timezone-aware receivedAt.",
    );
  const result = parseEmail(sample);
  console.log(
    JSON.stringify(
      {
        ...result,
        verified: false,
        note: "Local parser validation only. Record a real example explicitly in Coverage; synthetic fixtures never verify routes.",
      },
      null,
      2,
    ),
  );
  process.exitCode = result.outcome === "review" ? 2 : 0;
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
