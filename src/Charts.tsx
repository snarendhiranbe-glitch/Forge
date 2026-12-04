import {
  Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from 'recharts'

type Props = {
  kind: 'production' | 'trend' | 'yield'
  data?: { day: string; produced: number; rejected: number }[]
  accepted?: number
  rejected?: number
}

export default function Charts({ kind, data = [], accepted = 0, rejected = 0 }: Props) {
  if (kind === 'yield') {
    return <ResponsiveContainer width="100%" height="100%">
      <PieChart><Pie data={[{ name: 'Accepted', value: accepted }, { name: 'Rejected', value: rejected }]} dataKey="value" innerRadius={66} outerRadius={88} paddingAngle={4} stroke="none">
        <Cell fill="#318b7b" /><Cell fill="#e18c73" />
      </Pie><Tooltip /></PieChart>
    </ResponsiveContainer>
  }

  const isProduction = kind === 'production'
  return <ResponsiveContainer width="100%" height="100%">
    <AreaChart data={data} margin={{ top: 10, right: isProduction ? 4 : 6, left: isProduction ? -18 : -15, bottom: 0 }}>
      <defs><linearGradient id={isProduction ? 'unitsFill' : 'trendFill'} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={isProduction ? '#278b83' : '#e18c73'} stopOpacity={0.19} />
        <stop offset="95%" stopColor={isProduction ? '#278b83' : '#e18c73'} stopOpacity={0} />
      </linearGradient></defs>
      <CartesianGrid stroke="#edf0f1" vertical={false} />
      <XAxis dataKey="day" axisLine={false} tickLine={false} tick={{ fill: '#8a9394', fontSize: 11 }} dy={10} />
      <YAxis axisLine={false} tickLine={false} tick={{ fill: '#8a9394', fontSize: 11 }} />
      <Tooltip contentStyle={{ borderRadius: 12, border: '1px solid #e8eded', boxShadow: '0 8px 24px #12242612' }} />
      {isProduction ? <>
        <Area type="monotone" dataKey="produced" name="Produced" stroke="#278b83" strokeWidth={2.5} fill="url(#unitsFill)" />
        <Area type="monotone" dataKey="rejected" name="Rejected" stroke="#e28c73" strokeWidth={2} fill="transparent" />
      </> : <>
        <Area type="monotone" dataKey="rejected" name="Rejected" stroke="#e18c73" strokeWidth={2.5} fill="url(#trendFill)" />
        <Area type="monotone" dataKey="produced" name="Produced" stroke="#318b7b" strokeWidth={2} fill="transparent" />
      </>}
    </AreaChart>
  </ResponsiveContainer>
}
