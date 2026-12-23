export interface ChartDataset {
  label: string;
  data: Array<number | null | undefined>;
}

export interface ChartPayload {
  chart_type: 'bar' | 'pie' | 'line';
  title: string;
  labels: string[];
  datasets: ChartDataset[];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function buildSeriesChartData(data: ChartPayload): {
  rows: Array<Record<string, string | number | undefined>>;
  hasMissingValues: boolean;
} {
  let hasMissingValues = false;
  const rows = data.labels.map((label, i) => {
    const point: Record<string, string | number | undefined> = { name: label };
    data.datasets.forEach((ds) => {
      const value = ds.data[i];
      if (isFiniteNumber(value)) {
        point[ds.label] = value;
      } else {
        hasMissingValues = true;
      }
    });
    return point;
  });
  return { rows, hasMissingValues };
}

export function buildPieChartData(data: ChartPayload): {
  slices: Array<{ name: string; value: number }>;
  hasMissingValues: boolean;
} {
  let hasMissingValues = false;
  const slices: Array<{ name: string; value: number }> = [];
  const primary = data.datasets[0]?.data ?? [];

  data.labels.forEach((label, i) => {
    const value = primary[i];
    if (isFiniteNumber(value)) {
      slices.push({ name: label, value });
    } else {
      hasMissingValues = true;
    }
  });

  return { slices, hasMissingValues };
}

