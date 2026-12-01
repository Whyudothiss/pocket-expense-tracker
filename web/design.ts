import type { Category } from "../shared/model";

// Stable category colours shared by charts, legends and transaction amounts.
export const categoryColours: Record<Category, string> = {
  "Food & drinks": "#6b8be0",
  Groceries: "#3db3a0",
  Transport: "#e3b25a",
  Shopping: "#d9708a",
  Entertainment: "#7b8fa2",
  Health: "#8b976d",
  Travel: "#547e8f",
  Bills: "#8b95a4",
  Income: "#8b8174",
  Uncategorised: "#7a8496",
};
