'use client';

import {
  BarChart, Bar, PieChart, Pie, Cell, LineChart, Line,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer
} from 'recharts';

import {
  buildPieChartData,
  buildSeriesChartData,
  type ChartPayload,
} from '@/lib/chartData';

export type { ChartPayload };

const COLORS = [
  '#818cf8', '#34d399', '#f472b6', '#fbbf24', '#60a5fa',
  '#a78bfa', '#fb923c', '#2dd4bf', '#e879f9', '#4ade80'
];

export default function ChatChart({ data }: { data: ChartPayload }) {
  const { rows: chartData, hasMissingValues: seriesHasMissing } = buildSeriesChartData(data);
  const { slices: pieData, hasMissingValues: pieHasMissing } = buildPieChartData(data);
  const hasMissingValues = data.chart_type === 'pie' ? pieHasMissing : seriesHasMissing;

  const renderChart = () => {
    switch (data.chart_type) {
      case 'pie': {
        if (pieData.length === 0) {
          return (
            <p className="text-xs text-white/50 py-6 text-center">
              No chartable data available.
            </p>
          );
        }
        return (
          <ResponsiveContainer width="100%" height={260}>
            <PieChart>
              <Pie
                data={pieData}
                cx="50%"
                cy="50%"
                innerRadius={50}
                outerRadius={90}
                paddingAngle={4}
                dataKey="value"
                animationBegin={0}
                animationDuration={800}
                animationEasing="ease-out"
              >
                {pieData.map((_, idx) => (
                  <Cell key={idx} fill={COLORS[idx % COLORS.length]} />
                ))}
              </Pie>
              <Tooltip
                contentStyle={{
                  background: '#171717',
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: '10px',
                  color: '#ececec',
                  fontSize: '12px',
                }}
              />
              <Legend
                wrapperStyle={{ color: '#b4b4b4', fontSize: '11px' }}
              />
            </PieChart>
          </ResponsiveContainer>
        );
      }

      case 'line':
        return (
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
              <XAxis dataKey="name" tick={{ fill: '#888', fontSize: 11 }} axisLine={{ stroke: 'rgba(255,255,255,0.1)' }} />
              <YAxis tick={{ fill: '#888', fontSize: 11 }} axisLine={{ stroke: 'rgba(255,255,255,0.1)' }} />
              <Tooltip
                contentStyle={{
                  background: '#171717',
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: '10px',
                  color: '#ececec',
                  fontSize: '12px',
                }}
              />
              <Legend wrapperStyle={{ color: '#b4b4b4', fontSize: '11px' }} />
              {data.datasets.map((ds, idx) => (
                <Line
                  key={ds.label}
                  type="monotone"
                  dataKey={ds.label}
                  stroke={COLORS[idx % COLORS.length]}
                  strokeWidth={2}
                  dot={{ fill: COLORS[idx % COLORS.length], r: 4 }}
                  animationBegin={0}
                  animationDuration={800}
                  animationEasing="ease-out"
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        );

      case 'bar':
      default:
        return (
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
              <XAxis dataKey="name" tick={{ fill: '#888', fontSize: 11 }} axisLine={{ stroke: 'rgba(255,255,255,0.1)' }} />
              <YAxis tick={{ fill: '#888', fontSize: 11 }} axisLine={{ stroke: 'rgba(255,255,255,0.1)' }} />
              <Tooltip
                contentStyle={{
                  background: '#171717',
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: '10px',
                  color: '#ececec',
                  fontSize: '12px',
                }}
              />
              <Legend wrapperStyle={{ color: '#b4b4b4', fontSize: '11px' }} />
              {data.datasets.map((ds, idx) => (
                <Bar
                  key={ds.label}
                  dataKey={ds.label}
                  fill={COLORS[idx % COLORS.length]}
                  radius={[4, 4, 0, 0]}
                  animationBegin={0}
                  animationDuration={800}
                  animationEasing="ease-out"
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        );
    }
  };

  return (
    <div className="w-full my-2.5 p-3.5 rounded-xl bg-[#2a2a2a] border border-white/10 animate-fadeInUp min-w-0">
      <p className="text-xs font-medium text-[#ececec] tracking-wide mb-2">
        {data.title}
      </p>
      {hasMissingValues && (
        <p className="text-[11px] text-amber-300/90 mb-2">
          Missing data points are omitted rather than plotted as zero.
        </p>
      )}
      {renderChart()}
    </div>
  );
}
