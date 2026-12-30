import { COUNT_STATUS_LABELS, type CountBinStatus, type CountStatus } from '@wms/shared';
import { Badge } from '../../components/ui/badge';

const TONE: Record<CountStatus, 'neutral' | 'blue' | 'amber' | 'green' | 'red'> = {
  COUNTING: 'amber',
  REVIEW: 'blue',
  CLOSED: 'green',
  CANCELLED: 'red',
};

export function CountStatusBadge({ status }: { status: CountStatus }) {
  return <Badge tone={TONE[status]}>{COUNT_STATUS_LABELS[status]}</Badge>;
}

const BIN_TONE: Record<CountBinStatus, 'neutral' | 'blue' | 'green' | 'red'> = {
  PENDING: 'neutral',
  COUNTED: 'blue',
  APPROVED: 'green',
  CANCELLED: 'red',
};
const BIN_LABEL: Record<CountBinStatus, string> = {
  PENDING: 'to count',
  COUNTED: 'counted',
  APPROVED: 'approved',
  CANCELLED: 'cancelled',
};

export function CountBinBadge({ status }: { status: CountBinStatus }) {
  return <Badge tone={BIN_TONE[status]}>{BIN_LABEL[status]}</Badge>;
}
