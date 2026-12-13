const timeFormat = new Intl.RelativeTimeFormat('en', {numeric: 'auto'});
export default function CommitTime({date, now}: {date: string; now: number}) {
  const time = Date.parse(date);
  if (!Number.isFinite(time)) return null;
  const age = Math.max(0, (now - time) / 1000);
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]] as const;
  const unit = units.find(([, seconds]) => age >= seconds);
  return <time dateTime={date} title={new Date(time).toLocaleString()}>
    {unit ? timeFormat.format(-Math.floor(age / unit[1]), unit[0]) : 'just now'}
  </time>;
}
