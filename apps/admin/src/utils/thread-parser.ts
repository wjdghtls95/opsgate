import type { ThreadMessageInput } from "@opsgate/shared";

export function parseThreadLines(rawText: string): ThreadMessageInput[] {
  return rawText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const colonIndex = line.indexOf(":");

      if (colonIndex > 0 && colonIndex < 24) {
        return {
          author: line.slice(0, colonIndex).trim(),
          content: line.slice(colonIndex + 1).trim(),
        };
      }

      return { author: "member", content: line };
    });
}
