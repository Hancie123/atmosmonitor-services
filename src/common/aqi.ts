/**
 * US EPA AQI categories. Mirrors App\Enums\AqiCategory in the core service so that
 * category keys match across services and the dashboard can render them unchanged.
 */
export interface AqiCategory {
  key: string;
  label: string;
  severity: number;
}

const CATEGORIES: ReadonlyArray<AqiCategory & { max: number }> = [
  { key: 'good', label: 'Good', severity: 0, max: 50 },
  { key: 'moderate', label: 'Moderate', severity: 1, max: 100 },
  { key: 'unhealthy_sensitive', label: 'Unhealthy for Sensitive Groups', severity: 2, max: 150 },
  { key: 'unhealthy', label: 'Unhealthy', severity: 3, max: 200 },
  { key: 'very_unhealthy', label: 'Very Unhealthy', severity: 4, max: 300 },
  { key: 'hazardous', label: 'Hazardous', severity: 5, max: Number.POSITIVE_INFINITY },
];

export function aqiCategory(usAqi: number): AqiCategory {
  const match = CATEGORIES.find((category) => usAqi <= category.max)!;

  return { key: match.key, label: match.label, severity: match.severity };
}

export function aqiCategoryByKey(key: string): AqiCategory | undefined {
  const match = CATEGORIES.find((category) => category.key === key);

  return match && { key: match.key, label: match.label, severity: match.severity };
}
