import { type ReactNode } from 'react';
import { channelLabel, countryName, deviceLabel } from '../format';

export function rowLabel(dim: string, v: string, links?: Map<string, string>): ReactNode {
  if (dim === 'country') return countryName(v);
  // Money from a payment we couldn't tie to a visit: no source to name.
  if ((dim === 'source' && v === 'Unattributed') || (dim === 'channel' && v === 'unattributed'))
    return 'Not tied to a visit';
  if (dim === 'channel') return channelLabel(v);
  if (dim === 'device') return deviceLabel(v);
  if (dim === 'link_id') return links?.get(v) ?? (v ? v : <span className="text-muted">(no tracked link)</span>);
  if ((dim === 'utm_campaign' || dim === 'utm_source' || dim === 'utm_medium') && !v)
    return <span className="text-muted">(none)</span>;
  if (dim === 'source' && !v) return 'Direct';
  return v || <span className="text-muted">(none)</span>;
}
