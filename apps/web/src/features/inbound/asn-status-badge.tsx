import { ASN_STATUS_LABELS, type AsnStatus } from '@wms/shared';
import { Badge } from '../../components/ui/badge';

const TONE: Record<AsnStatus, 'neutral' | 'blue' | 'amber' | 'green' | 'red'> = {
  OPEN: 'neutral',
  ARRIVED: 'blue',
  RECEIVING: 'amber',
  RECEIVED: 'amber',
  CLOSED: 'green',
  CANCELLED: 'red',
};

export function AsnStatusBadge({ status }: { status: AsnStatus }) {
  return <Badge tone={TONE[status]}>{ASN_STATUS_LABELS[status]}</Badge>;
}
