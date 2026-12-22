/** One Advisor recommendation as an ARM resource: its path, for the reads and the writes. */
import { encodedPath, parseRecommendationArmId } from "../arm-paths.ts";

export const recommendationPath = (id: string, ...rest: string[]) => {
  const parts = parseRecommendationArmId(id);
  return encodedPath(
    parts.resourceUri,
    "providers",
    "Microsoft.Advisor",
    "recommendations",
    parts.recommendationName,
    ...rest,
  );
};
