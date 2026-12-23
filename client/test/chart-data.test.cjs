const assert = require('node:assert/strict');
const test = require('node:test');
const { buildSeriesChartData, buildPieChartData } = require('../lib/chartData.ts');

test('series chart omits missing values while preserving real zeroes', () => {
  const { rows, hasMissingValues } = buildSeriesChartData({
    chart_type: 'bar',
    title: 'Quarterly Revenue',
    labels: ['Q1', 'Q2', 'Q3'],
    datasets: [{ label: 'Revenue', data: [0, undefined, 120] }],
  });

  assert.equal(hasMissingValues, true);
  assert.equal(rows[0].Revenue, 0);
  assert.equal('Revenue' in rows[1], false);
  assert.equal(rows[2].Revenue, 120);
});

test('pie chart omits missing slices while keeping real zero slices', () => {
  const { slices, hasMissingValues } = buildPieChartData({
    chart_type: 'pie',
    title: 'Share',
    labels: ['A', 'B', 'C'],
    datasets: [{ label: 'Share', data: [0, null, 100] }],
  });

  assert.equal(hasMissingValues, true);
  assert.deepEqual(slices, [
    { name: 'A', value: 0 },
    { name: 'C', value: 100 },
  ]);
});

