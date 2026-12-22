export interface RecommendationSignal {
  /** Match between the viewer's interests and the content category, from 0 to 1. */
  categoryMatch: number;
  /** Engagement rate, from 0 to 1. */
  engagementRate: number;
  /** Video completion rate, from 0 to 1. */
  completionRate: number;
  sameCountry: boolean;
  /** Content age in hours. Negative or invalid values are treated as zero. */
  ageHours: number;
  followsCreator: boolean;
}

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

const normalizeAgeHours = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, value) : 0;

/**
 * Produces a stable 0–100 relevance score.
 * Invalid analytics values cannot inflate the score or propagate NaN.
 */
export const calculateRecommendationScore = (signal: RecommendationSignal): number => {
  const categoryMatch = clamp01(signal.categoryMatch);
  const engagementRate = clamp01(signal.engagementRate);
  const completionRate = clamp01(signal.completionRate);
  const ageHours = normalizeAgeHours(signal.ageHours);
  const recency = ageHours < 48 ? 1 : Math.max(0, 1 - ageHours / 720);

  return Math.round(
    categoryMatch * 30 +
      engagementRate * 25 +
      completionRate * 20 +
      (signal.sameCountry ? 10 : 0) +
      recency * 10 +
      (signal.followsCreator ? 5 : 0),
  );
};
