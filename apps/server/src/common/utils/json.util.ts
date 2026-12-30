/**
 * Extracts and parses the first JSON object from an LLM text response.
 * Returns null if no valid JSON object can be extracted.
 */
export function extractJsonObject<T>(rawText: string): T | null {
  const trimmed = rawText.trim();

  if (!trimmed) {
    return null;
  }

  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);

  if (!jsonMatch) {
    return null;
  }

  try {
    return JSON.parse(jsonMatch[0]) as T;
  } catch {
    return null;
  }
}
